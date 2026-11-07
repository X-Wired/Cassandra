//! Pipeline planning retains global semantics while sinks consume ordered batches.
use super::*;
use crate::execution::{ExecutionContext, external, fold_batches, source, storage};
use anyhow::Context;

fn select(plan: LazyFrame, query: &str) -> Result<LazyFrame> {
    let mut sql = SqlEngine::new();
    sql.register_lazy("data", plan);
    sql.plan(query)
}
fn replace(plan: LazyFrame, column: &str, expression: &str) -> Result<LazyFrame> {
    let mut inspect = plan.clone();
    let schema = inspect.collect_schema()?;
    let exists = schema.contains(column);
    let mut columns = schema
        .iter_names()
        .map(|name| {
            if name.as_str() == column {
                format!("({expression}) AS {}", ident(column))
            } else {
                ident(name)
            }
        })
        .collect::<Vec<_>>();
    if !exists {
        columns.push(format!("({expression}) AS {}", ident(column)));
    }
    select(plan, &format!("SELECT {} FROM data", columns.join(",")))
}
fn snapshot(plan: LazyFrame, ctx: &ExecutionContext) -> Result<LazyFrame> {
    let path = ctx.workspace.file("parquet");
    storage::parquet(plan, &path, "zstd", ctx)?;
    crate::core::loader::scan_file(&path, None)
}

pub fn execute(config: &PipelineConfig, ctx: &ExecutionContext) -> Result<LazyFrame> {
    if !config.outputs.is_empty() {
        config.validate_outputs()?;
        return execute(&config.output_config(&config.effective_outputs()[0])?, ctx);
    }
    if config.sources.is_empty() {
        bail!("Pipeline must declare at least one source");
    }
    let mut frames = HashMap::new();
    for input in &config.sources {
        ctx.check()?;
        if frames
            .insert(
                input.name.clone(),
                source::prepare_with_options(
                    &input.path,
                    ctx,
                    input.read_options.as_ref().or_else(|| {
                        ctx.options
                            .source_options
                            .get(&input.path)
                            .or_else(|| ctx.options.source_options.get(Path::new("*")))
                    }),
                )?,
            )
            .is_some()
        {
            bail!("Duplicate pipeline source name '{}'", input.name);
        }
    }
    let mut base = config.sources[0].name.clone();
    for join in &config.joins {
        ctx.check()?;
        if join.on.is_empty() {
            bail!("Join requires at least one key");
        }
        let left = frames
            .get(&join.left)
            .context("Unknown left join source")?
            .clone();
        let right = frames
            .get(&join.right)
            .context("Unknown right join source")?
            .clone();
        let how = match join.how {
            PipelineJoinType::Inner => JoinType::Inner,
            PipelineJoinType::Left => JoinType::Left,
            PipelineJoinType::Full => JoinType::Full,
        };
        let on = join.on.iter().map(col).collect::<Vec<_>>();
        frames.insert(
            join.left.clone(),
            left.join(right, on.clone(), on, JoinArgs::new(how)),
        );
        base = join.left.clone();
    }
    let mut plan = frames
        .remove(&base)
        .context("Pipeline base source not found")?;
    for operation in &config.transformations {
        ctx.check()?;
        plan = match operation {
            PipelineOp::Filter { column, op, value } => {
                let predicate = if value.is_null() && (op == "eq" || op == "ne") {
                    format!(
                        "{} IS {}NULL",
                        ident(column),
                        if op == "ne" { "NOT " } else { "" }
                    )
                } else {
                    let operator = match op.as_str() {
                        "eq" => "=",
                        "ne" => "<>",
                        "gt" => ">",
                        "gte" => ">=",
                        "lt" => "<",
                        "lte" => "<=",
                        _ => bail!("Unsupported filter operator '{op}'"),
                    };
                    format!("{} {operator} {}", ident(column), sql_value(value))
                };
                select(plan, &format!("SELECT * FROM data WHERE {predicate}"))?
            }
            PipelineOp::Cast { column, to } => replace(
                plan,
                column,
                &format!("CAST({} AS {})", ident(column), sql_type(to)?),
            )?,
            PipelineOp::Derive { column, expression } => {
                let derived = replace(plan, column, expression)?;
                if ctx.options.mode == crate::execution::ExecutionMode::Chunked {
                    crate::execution::preflight::validate_sql_plan(&derived)?;
                }
                derived
            }
            PipelineOp::FilterNotNull { column } => plan.filter(col(column).is_not_null()),
            PipelineOp::DropNulls { columns } => {
                let mut inspect = plan.clone();
                let schema = inspect.collect_schema()?;
                let names = if columns.is_empty() {
                    schema
                        .iter_names()
                        .map(ToString::to_string)
                        .collect::<Vec<_>>()
                } else {
                    columns.clone()
                };
                let predicate = names
                    .iter()
                    .fold(lit(true), |p, n| p.and(col(n).is_not_null()));
                plan.filter(predicate)
            }
            PipelineOp::Limit { n } => {
                plan.limit(IdxSize::try_from(*n).context("Limit exceeds Polars row index")?)
            }
            PipelineOp::DropDuplicates { columns } => {
                external::deduplicate(snapshot(plan, ctx)?, columns, ctx)?
            }
            PipelineOp::Winsorize {
                column,
                lower,
                upper,
            } => {
                if !(0.0..=0.5).contains(lower) || !(0.5..=1.0).contains(upper) || lower >= upper {
                    bail!(
                        "Winsorize quantiles must straddle 0.5 and satisfy 0 <= lower < upper <= 1"
                    );
                }
                let current = snapshot(plan, ctx)?;
                let bounds =
                    external::numeric_quantiles(current.clone(), column, &[*lower, *upper], ctx)?;
                if let (Some(lo), Some(hi)) = (bounds[0], bounds[1]) {
                    replace(
                        current,
                        column,
                        &format!(
                            "CASE WHEN {} < {lo} THEN {lo} WHEN {} > {hi} THEN {hi} ELSE {} END",
                            ident(column),
                            ident(column),
                            ident(column)
                        ),
                    )?
                } else {
                    current
                }
            }
            PipelineOp::Impute {
                column,
                strategy,
                value,
            } => {
                let current = if strategy == "constant" {
                    plan
                } else {
                    snapshot(plan, ctx)?
                };
                let fill = match strategy.as_str() {
                    "constant" => Some(sql_value(
                        value
                            .as_ref()
                            .context("constant imputation requires a value")?,
                    )),
                    "mean" => {
                        let name = column.clone();
                        let (sum, n) = fold_batches(
                            current
                                .clone()
                                .select([col(column).cast(DataType::Float64)]),
                            ctx,
                            (0.0f64, 0u64),
                            move |s, df| {
                                for v in df.column(&name)?.f64()?.iter().flatten() {
                                    s.0 += v;
                                    s.1 += 1;
                                }
                                Ok(())
                            },
                        )?;
                        if n == 0 {
                            bail!("Cannot compute mean for '{column}'");
                        }
                        Some((sum / n as f64).to_string())
                    }
                    "median" => Some(
                        external::numeric_quantiles(current.clone(), column, &[0.5], ctx)?[0]
                            .with_context(|| format!("Cannot compute median for '{column}'"))?
                            .to_string(),
                    ),
                    "mode" => external::mode(
                        current.clone().filter(col(column).is_not_null()),
                        column,
                        ctx,
                    )?
                    .map(|v| sql_value_from_any(&v)),
                    _ => bail!("Unsupported imputation strategy '{strategy}'"),
                };
                if let Some(fill) = fill {
                    replace(
                        current,
                        column,
                        &format!("COALESCE({}, {fill})", ident(column)),
                    )?
                } else {
                    current
                }
            }
        };
    }
    Ok(plan)
}
