//! Conservative typed-plan inspection: unsupported global expressions never fall
//! through silently to Polars' in-memory expression executor.
use super::*;
use polars_plan::dsl::{AggExpr, BooleanFunction, DslPlan, FunctionExpr};

fn expression(expr: &Expr) -> Result<()> {
    match expr {
        Expr::Column(_) | Expr::Literal(_) | Expr::Selector(_) => Ok(()),
        Expr::Alias(e, _) | Expr::Cast { expr: e, .. } | Expr::KeepName(e) => expression(e),
        Expr::BinaryExpr { left, right, .. } => {
            expression(left)?;
            expression(right)
        }
        Expr::Ternary {
            predicate,
            truthy,
            falsy,
        } => {
            expression(predicate)?;
            expression(truthy)?;
            expression(falsy)
        }
        Expr::Len => Ok(()),
        Expr::Agg(
            AggExpr::Min { input, .. }
            | AggExpr::Max { input, .. }
            | AggExpr::Mean(input)
            | AggExpr::Sum(input)
            | AggExpr::Count { input, .. }
            | AggExpr::Std(input, _)
            | AggExpr::Var(input, _)
            | AggExpr::First(input)
            | AggExpr::Last(input),
        ) => expression(input),
        Expr::Function {
            input,
            function:
                FunctionExpr::Boolean(
                    BooleanFunction::IsNull
                    | BooleanFunction::IsNotNull
                    | BooleanFunction::IsFinite
                    | BooleanFunction::IsInfinite
                    | BooleanFunction::IsNan
                    | BooleanFunction::IsNotNan
                    | BooleanFunction::Not
                    | BooleanFunction::AllHorizontal
                    | BooleanFunction::AnyHorizontal,
                )
                | FunctionExpr::FillNull
                | FunctionExpr::Negate
                | FunctionExpr::Pow(_)
                | FunctionExpr::NullCount,
        } => {
            for e in input {
                expression(e)?;
            }
            Ok(())
        }
        _ => bail!(ExecutionError::Unsupported(format!(
            "This SQL expression requires materialization: {expr:?}"
        ))),
    }
}
fn visit(plan: &DslPlan) -> Result<()> {
    match plan {
        DslPlan::Scan { .. } | DslPlan::DataFrameScan { .. } => Ok(()),
        DslPlan::Select { input, expr, .. }
        | DslPlan::HStack {
            input, exprs: expr, ..
        } => {
            for e in expr {
                expression(e)?;
            }
            visit(input)
        }
        DslPlan::Filter { input, predicate } => {
            expression(predicate)?;
            visit(input)
        }
        DslPlan::Slice { input, .. } | DslPlan::Sink { input, .. } => visit(input),
        DslPlan::GroupBy {
            input,
            keys,
            aggs,
            predicates,
            apply,
            ..
        } => {
            if apply.is_some() {
                bail!(ExecutionError::Unsupported(
                    "SQL group callback requires materialization".into()
                ));
            }
            for e in keys.iter().chain(aggs).chain(predicates) {
                expression(e)?;
            }
            visit(input)
        }
        DslPlan::Join {
            input_left,
            input_right,
            left_on,
            right_on,
            predicates,
            options,
        } => {
            if !matches!(
                options.args.how,
                JoinType::Inner | JoinType::Left | JoinType::Full
            ) || !predicates.is_empty()
                || left_on.is_empty()
            {
                bail!(ExecutionError::Unsupported(
                    "Chunked SQL supports inner, left and full equi-joins only".into()
                ));
            }
            for e in left_on.iter().chain(right_on).chain(predicates) {
                expression(e)?;
            }
            visit(input_left)?;
            visit(input_right)
        }
        DslPlan::Sort {
            input, by_column, ..
        } => {
            for e in by_column {
                expression(e)?;
            }
            visit(input)
        }
        DslPlan::Union { inputs, .. } | DslPlan::SinkMultiple { inputs } => {
            for input in inputs {
                visit(input)?;
            }
            Ok(())
        }
        DslPlan::IR { dsl, .. } => visit(dsl),
        _ => bail!(ExecutionError::Unsupported(
            "SQL plan contains an operation outside the bounded execution subset".into()
        )),
    }
}
pub fn validate_sql_plan(plan: &LazyFrame) -> Result<()> {
    visit(&plan.logical_plan)
}
