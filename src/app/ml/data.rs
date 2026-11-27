use super::*;
use crate::execution::{fold_batches, source};
use polars::prelude::*;

pub(super) fn fingerprints(request: &Request) -> Result<Vec<SourceFingerprint>> {
    request
        .sources
        .iter()
        .map(|source| {
            let actual = SourceFingerprint::read(&source.path)?;
            if source.fingerprint.as_ref().is_some_and(|expected| {
                expected.bytes != actual.bytes || expected.modified_nanos != actual.modified_nanos
            }) {
                bail!(ExecutionError::SourceChanged(source.path.clone()));
            }
            Ok(actual)
        })
        .collect()
}

pub(super) fn prepare(
    ctx: &ExecutionContext,
    report: &mut Report,
    paths: &BTreeMap<PathBuf, PathBuf>,
) -> Result<()> {
    let request = &report.request;
    let selected: Vec<_> = request.columns().collect();
    // Leave space for Polars buffers, hash tables and the result of a join.
    let budget = ctx.limits.memory_bytes / 4;
    let output = match &request.combine {
        Combine::Append => {
            let mut output: Option<DataFrame> = None;
            for source in &request.sources {
                let retained = output.as_ref().map_or(0, size);
                let frame = load(
                    source,
                    paths,
                    &selected,
                    false,
                    budget.saturating_sub(retained),
                    ctx,
                )?;
                report.sources.push(SourceRows {
                    source_id: source.id.clone(),
                    rows: frame.height() as u64,
                });
                match &mut output {
                    Some(accumulated) => append(accumulated, frame, &source.alias)?,
                    None => output = Some(frame),
                }
            }
            output.context("Choose at least one source")?
        }
        Combine::Join { base_id, steps } => {
            let mut required: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
            for name in &selected {
                let (id, name) = name.split_once(':').context("Invalid joined column")?;
                required.entry(id).or_default().push(name);
            }
            for step in steps {
                for pair in &step.keys {
                    let (id, name) = pair.left.split_once(':').context("Invalid left key")?;
                    required.entry(id).or_default().push(name);
                    required
                        .entry(&step.source_id)
                        .or_default()
                        .push(&pair.right);
                }
            }
            for columns in required.values_mut() {
                columns.sort_unstable();
                columns.dedup();
            }
            let mut input = |id: &str, limit| -> Result<DataFrame> {
                let source = request
                    .sources
                    .iter()
                    .find(|entry| entry.id == id)
                    .context("Missing join source")?;
                let frame = load(source, paths, &required[id], true, limit, ctx)?;
                report.sources.push(SourceRows {
                    source_id: id.to_owned(),
                    rows: frame.height() as u64,
                });
                Ok(frame)
            };
            let mut frame = input(base_id, budget)?;
            for step in steps {
                ctx.check()?;
                let right = input(&step.source_id, budget.saturating_sub(size(&frame)))?;
                let (joined, rows) = join(frame, right, step, budget, ctx)?;
                report.joins.push(rows);
                frame = joined;
            }
            frame.select(selected.iter().copied())?
        }
    };
    ctx.check()?;
    ensure!(
        output.height() > 0,
        "The selected sources and joins produced no rows"
    );
    ensure!(
        output
            .columns()
            .iter()
            .all(|column| supported(column.dtype())),
        "ML columns must contain numbers, booleans, text or dates"
    );
    if request.task == Task::Regression
        && let Some(target) = &request.target
    {
        ensure!(
            output.column(target)?.dtype().is_primitive_numeric(),
            "Regression requires a numeric target"
        );
    }
    for fingerprint in &report.fingerprints {
        fingerprint.verify()?;
    }
    crate::execution::storage::parquet(
        output.lazy(),
        &ctx.workspace.path.join("data.parquet"),
        "uncompressed",
        ctx,
    )?;
    Ok(())
}

fn supported(dtype: &DataType) -> bool {
    dtype.is_primitive_numeric()
        || matches!(
            dtype,
            DataType::Boolean
                | DataType::String
                | DataType::Date
                | DataType::Datetime(..)
                | DataType::Null
        )
}

fn size(frame: &DataFrame) -> u64 {
    // Arrow's visible buffer size omits the working arrays for fixed-width keys.
    (frame.estimated_size() as u64).max(
        (frame.height() as u64)
            .saturating_mul(frame.width() as u64)
            .saturating_mul(8),
    )
}

fn check_size(bytes: u64, budget: u64) -> Result<()> {
    if bytes > budget {
        bail!(ExecutionError::ResourceLimit(
            "ML data exceeds the memory budget. Select fewer columns or prepare a smaller source in SQL Lab or Pipelines.".into()
        ));
    }
    Ok(())
}

fn load(
    entry: &projects::CatalogEntry,
    paths: &BTreeMap<PathBuf, PathBuf>,
    columns: &[&str],
    qualified: bool,
    budget: u64,
    ctx: &ExecutionContext,
) -> Result<DataFrame> {
    let mut scan =
        source::prepare_with_options(&paths[&entry.path], ctx, Some(&entry.read_options))
            .with_context(|| format!("Reading source {}", entry.alias))?;
    let schema = scan.collect_schema()?;
    let expressions = columns
        .iter()
        .map(|name| {
            let dtype = schema
                .get(*name)
                .with_context(|| format!("Column {name} is missing from {}", entry.alias))?;
            let expression = if dtype.is_categorical() {
                col(*name).cast(DataType::String)
            } else {
                col(*name)
            };
            Ok(if qualified {
                expression.alias(format!("{}:{name}", entry.id))
            } else {
                expression
            })
        })
        .collect::<Result<Vec<_>>>()?;
    let mut projected = scan.select(expressions);
    let schema = projected.collect_schema()?;
    fold_batches(
        projected,
        ctx,
        DataFrame::empty_with_schema(&schema),
        move |frame, batch| {
            check_size(size(frame).saturating_add(size(&batch)), budget)?;
            frame.vstack_mut(&batch)?;
            Ok(())
        },
    )
}

fn append(left: &mut DataFrame, mut right: DataFrame, alias: &str) -> Result<()> {
    for name in left.get_column_names_owned() {
        let l = left.column(&name)?;
        let r = right.column(&name)?;
        if l.dtype() == r.dtype() {
            continue;
        }
        if l.dtype() == &DataType::Null {
            left.with_column(l.cast(r.dtype())?)?;
        } else if r.dtype() == &DataType::Null {
            right.with_column(r.cast(l.dtype())?)?;
        } else {
            bail!(
                "Column {name} has incompatible types when appending {alias} ({:?} and {:?})",
                l.dtype(),
                r.dtype()
            );
        }
    }
    left.vstack_mut(&right)?;
    Ok(())
}

fn key_counts(frame: &DataFrame, keys: &[String], count: &str) -> Result<DataFrame> {
    let keys: Vec<_> = keys.iter().map(col).collect();
    let non_null = keys
        .iter()
        .map(|key| key.clone().is_not_null())
        .reduce(Expr::and)
        .context("Join requires keys")?;
    Ok(frame
        .clone()
        .lazy()
        .filter(non_null)
        .group_by(keys)
        .agg([len().cast(DataType::UInt64).alias(count)])
        .collect()?)
}

fn join(
    left: DataFrame,
    right: DataFrame,
    step: &JoinStep,
    budget: u64,
    ctx: &ExecutionContext,
) -> Result<(DataFrame, JoinRows)> {
    let left_keys: Vec<_> = step.keys.iter().map(|pair| pair.left.clone()).collect();
    let right_keys: Vec<_> = step
        .keys
        .iter()
        .map(|pair| format!("{}:{}", step.source_id, pair.right))
        .collect();
    for (l, r) in left_keys.iter().zip(&right_keys) {
        let dtype = left.column(l)?.dtype();
        ensure!(
            supported(dtype) && dtype == right.column(r)?.dtype(),
            "Join keys {l} and {r} must have the same supported type"
        );
    }
    let left_rows = left.height() as u64;
    let right_rows = right.height() as u64;
    let left_counts = key_counts(&left, &left_keys, "left_count")?;
    ctx.check()?;
    let right_counts = key_counts(&right, &right_keys, "right_count")?;
    ctx.check()?;
    if matches!(
        step.cardinality,
        Cardinality::OneToOne | Cardinality::OneToMany
    ) {
        ensure!(
            left_counts.column("left_count")?.u64()?.max().unwrap_or(0) <= 1,
            "Left keys are repeated in the join with {}",
            step.source_id
        );
    }
    if matches!(
        step.cardinality,
        Cardinality::OneToOne | Cardinality::ManyToOne
    ) {
        ensure!(
            right_counts
                .column("right_count")?
                .u64()?
                .max()
                .unwrap_or(0)
                <= 1,
            "Right keys are repeated in the join with {}",
            step.source_id
        );
    }
    let matches = left_counts.join(
        &right_counts,
        &left_keys,
        &right_keys,
        JoinArgs::new(JoinType::Inner),
        None,
    )?;
    let mut matched_left = 0u64;
    let mut matched_right = 0u64;
    let mut matched_pairs = 0u64;
    for (l, r) in matches
        .column("left_count")?
        .u64()?
        .into_no_null_iter()
        .zip(matches.column("right_count")?.u64()?.into_no_null_iter())
    {
        matched_left = matched_left.saturating_add(l);
        matched_right = matched_right.saturating_add(r);
        matched_pairs = matched_pairs.saturating_add(l.saturating_mul(r));
    }
    drop((matches, left_counts, right_counts));
    let unmatched_left = left_rows - matched_left;
    let unmatched_right = right_rows - matched_right;
    let keep_left = matches!(step.how, JoinKind::Left);
    let output_rows = matched_pairs.saturating_add(if keep_left { unmatched_left } else { 0 });
    let row_bytes = size(&left)
        .div_ceil(left_rows.max(1))
        .saturating_add(size(&right).div_ceil(right_rows.max(1)));
    check_size(output_rows.saturating_mul(row_bytes), budget)?;
    ctx.check()?;
    let mut args = JoinArgs::new(if keep_left {
        JoinType::Left
    } else {
        JoinType::Inner
    })
    .with_coalesce(JoinCoalesce::KeepColumns);
    args.maintain_order = MaintainOrderJoin::LeftRight;
    let joined = left.join(&right, &left_keys, &right_keys, args, None)?;
    check_size(size(&joined), budget)?;
    ensure!(
        joined.height() as u64 == output_rows,
        "The join row count differs from its preflight"
    );
    Ok((
        joined,
        JoinRows {
            source_id: step.source_id.clone(),
            left_rows,
            right_rows,
            matched_left,
            matched_right,
            unmatched_left,
            unmatched_right,
            discarded_left: if keep_left { 0 } else { unmatched_left },
            discarded_right: unmatched_right,
            output_rows,
        },
    ))
}
