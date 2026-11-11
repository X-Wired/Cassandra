//! Multi-series chart plans and bounded rasterization for the EDA chart builder.
use super::comparison::{CatalogFailure, PlotCoverage};
use super::relationships::{Area, line, pixel, point};
use super::scatter::{COLORS, PlotScatter, ScatterDataset, axes, encode_png};
use super::*;
use crate::execution::{ExecutionContext, ExecutionOptions, SourceFingerprint, fold_batches};
use std::sync::atomic::AtomicBool;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChartKind {
    Scatter,
    Line,
    Bar,
    Bubble,
}
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChartAggregation {
    #[default]
    None,
    Sum,
    Mean,
    Min,
    Max,
    Count,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartSeries {
    pub label: String,
    pub x: String,
    pub y: String,
    pub size: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChartRequest {
    pub sources: Vec<projects::CatalogEntry>,
    pub series: Vec<ChartSeries>,
    pub kind: ChartKind,
    pub aggregation: ChartAggregation,
    pub coverage: PlotCoverage,
    #[serde(default)]
    pub options: ExecutionOptions,
}

fn series_plan(
    mut source: LazyFrame,
    series: &ChartSeries,
    request: &ChartRequest,
) -> Result<LazyFrame> {
    let schema = source.collect_schema()?;
    for name in [&series.x, &series.y].into_iter().chain(series.size.iter()) {
        if !schema
            .get(name)
            .is_some_and(crate::core::schema::is_numeric_dtype)
        {
            bail!("Numeric feature {name} is unavailable");
        }
    }
    let mut plan = source
        .select([
            col(&series.x).cast(DataType::Float64).alias("__x"),
            col(&series.y).cast(DataType::Float64).alias("__y"),
            series
                .size
                .as_ref()
                .map_or_else(|| lit(0f64), |name| col(name).cast(DataType::Float64))
                .alias("__z"),
        ])
        .filter(
            col("__x")
                .is_finite()
                .and(col("__y").is_finite())
                .and(col("__z").is_finite()),
        );
    let y = col("__y");
    let aggregate = match request.aggregation {
        ChartAggregation::None => None,
        ChartAggregation::Sum => Some(y.sum()),
        ChartAggregation::Mean => Some(y.mean()),
        ChartAggregation::Min => Some(y.min()),
        ChartAggregation::Max => Some(y.max()),
        ChartAggregation::Count => Some(y.count().cast(DataType::Float64)),
    };
    if let Some(aggregate) = aggregate {
        plan = plan
            .group_by([col("__x")])
            .agg([aggregate.alias("__y"), col("__z").mean()]);
    }
    if request.kind == ChartKind::Line {
        plan = plan.sort(["__x"], Default::default());
    }
    Ok(plan)
}

fn visit(frame: &DataFrame, mut accept: impl FnMut([f64; 3])) -> Result<()> {
    let (x, y, z) = (
        frame.column("__x")?.f64()?,
        frame.column("__y")?.f64()?,
        frame.column("__z")?.f64()?,
    );
    for row in 0..frame.height() {
        if let (Some(x), Some(y), Some(z)) = (x.get(row), y.get(row), z.get(row))
            && x.is_finite()
            && y.is_finite()
            && z.is_finite()
        {
            accept([x, y, z]);
        }
    }
    Ok(())
}
struct Scan {
    count: u64,
    bounds: Option<[f64; 6]>,
    sample: Vec<[f64; 3]>,
    random: u64,
}
impl Scan {
    fn add(&mut self, values: [f64; 3], limit: usize) {
        self.count += 1;
        let bounds = self.bounds.get_or_insert([
            values[0], values[0], values[1], values[1], values[2], values[2],
        ]);
        for (i, value) in values.into_iter().enumerate() {
            bounds[i * 2] = bounds[i * 2].min(value);
            bounds[i * 2 + 1] = bounds[i * 2 + 1].max(value);
        }
        if limit == 0 {
            return;
        }
        if self.sample.len() < limit {
            self.sample.push(values);
        } else {
            self.random ^= self.random << 13;
            self.random ^= self.random >> 7;
            self.random ^= self.random << 17;
            let index = (self.random % self.count) as usize;
            if index < limit {
                self.sample[index] = values;
            }
        }
    }
}

impl CassandraApp {
    pub fn plot_chart(
        &self,
        request: ChartRequest,
        cancel: Arc<AtomicBool>,
    ) -> Result<PlotScatter> {
        if request.sources.is_empty()
            || request.sources.len() > 6
            || request.series.is_empty()
            || request.series.len() > 12
        {
            bail!("Choose one to six datasets and one to twelve visible series");
        }
        if request.series.iter().any(|series| {
            series.label.trim().is_empty()
                || series.label.chars().count() > 100
                || (request.kind == ChartKind::Bubble && series.size.is_none())
        }) {
            bail!("Each series needs a label and bubble series need a size feature");
        }
        if request.aggregation != ChartAggregation::None
            && !matches!(request.kind, ChartKind::Line | ChartKind::Bar)
        {
            bail!("Aggregation is supported for line and bar charts");
        }
        let sample_limit = if request.coverage == PlotCoverage::Sample {
            50_000 / (request.sources.len() * request.series.len())
        } else {
            0
        };
        let mut sources = vec![];
        let mut failures = vec![];
        for source in &request.sources {
            let prepared = (|| -> Result<_> {
                source.read_options.validate()?;
                let fingerprint = SourceFingerprint::read(&source.path)?;
                if source
                    .fingerprint
                    .as_ref()
                    .is_some_and(|expected| expected != &fingerprint)
                {
                    bail!("Source changed. Refresh it before plotting");
                }
                let mut options = request.options.clone();
                options.row_limit = None;
                options.source_snapshots.clear();
                options
                    .source_options
                    .insert(source.path.clone(), source.read_options.clone());
                let ctx = ExecutionContext::new(options, cancel.clone())?;
                let plan = crate::execution::source::prepare(&source.path, &ctx)?;
                Ok((ctx, plan, fingerprint))
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match prepared {
                Ok(prepared) => sources.push((source, prepared)),
                Err(error) => failures.push(CatalogFailure {
                    source_id: source.id.clone(),
                    alias: source.alias.clone(),
                    message: format!("{error:#}"),
                }),
            }
        }
        let mut scans = vec![];
        let mut domain: Option<[f64; 6]> = None;
        for (source_index, (source, (ctx, base, fingerprint))) in sources.iter().enumerate() {
            for (series_index, series) in request.series.iter().enumerate() {
                let scanned = (|| -> Result<_> {
                    let plan = series_plan(base.clone(), series, &request)?;
                    let scan = fold_batches(
                        plan.clone(),
                        ctx,
                        Scan {
                            count: 0,
                            bounds: None,
                            sample: vec![],
                            random: 42,
                        },
                        move |scan, frame| visit(&frame, |values| scan.add(values, sample_limit)),
                    )?;
                    fingerprint.verify()?;
                    Ok((plan, scan))
                })();
                check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
                match scanned {
                    Ok((plan, scan)) => {
                        if let Some(bounds) = scan.bounds {
                            let merged = domain.get_or_insert(bounds);
                            for i in 0..3 {
                                merged[i * 2] = merged[i * 2].min(bounds[i * 2]);
                                merged[i * 2 + 1] = merged[i * 2 + 1].max(bounds[i * 2 + 1]);
                            }
                        }
                        scans.push((source_index, series_index, plan, scan));
                    }
                    Err(error) => failures.push(CatalogFailure {
                        source_id: source.id.clone(),
                        alias: format!("{} · {}", source.alias, series.label),
                        message: format!("{error:#}"),
                    }),
                }
            }
        }
        let mut domain = domain.unwrap_or([0., 1., 0., 1., 0., 1.]);
        if request.kind == ChartKind::Bar {
            domain[2] = domain[2].min(0.);
            domain[3] = domain[3].max(0.);
        }
        for i in 0..3 {
            (domain[i * 2], domain[i * 2 + 1]) =
                super::exploration::bounds(Some(domain[i * 2]), Some(domain[i * 2 + 1]));
        }
        let x = if request
            .series
            .iter()
            .all(|series| series.x == request.series[0].x)
        {
            request.series[0].x.clone()
        } else {
            "X · per series".into()
        };
        let y = request
            .series
            .iter()
            .map(|series| series.y.as_str())
            .collect::<Vec<_>>()
            .join(" / ");
        let mut pixels = axes([domain[0], domain[1], domain[2], domain[3]], &x, &y)?;
        let mut datasets = vec![];
        let mut colors = vec![];
        for (source_index, series_index, plan, mut scan) in scans {
            let (source, (ctx, _, fingerprint)) = &sources[source_index];
            let color_index = source_index * request.series.len() + series_index;
            let color = COLORS[color_index % COLORS.len()];
            let label = format!("{} · {}", source.alias, request.series[series_index].label);
            let mut previous = None;
            let bar_width = (808 / scan.count.max(1) as usize).clamp(1, 16);
            let kind = request.kind;
            let render = move |pixels: &mut Vec<u8>,
                               previous: &mut Option<(usize, usize)>,
                               values: [f64; 3]| {
                let px = 104 + super::exploration::bin(values[0], domain[0], domain[1], 808);
                let py = 32 + 483 - super::exploration::bin(values[1], domain[2], domain[3], 484);
                match kind {
                    ChartKind::Line => {
                        if let Some(from) = previous.take() {
                            line(pixels, from, (px, py), color);
                        }
                        *previous = Some((px, py));
                    }
                    ChartKind::Bar => {
                        let zero =
                            32 + 483 - super::exploration::bin(0., domain[2], domain[3], 484);
                        for x in px.saturating_sub(bar_width / 2).max(104)
                            ..=(px + bar_width / 2).min(911)
                        {
                            for y in py.min(zero)..=py.max(zero) {
                                pixel(pixels, x, y, color, 4);
                            }
                        }
                    }
                    _ => {}
                }
                if kind != ChartKind::Bar {
                    point(
                        pixels,
                        Area {
                            x: 104,
                            y: 32,
                            width: 808,
                            height: 484,
                        },
                        (values[0], values[1]),
                        [(domain[0], domain[1]), (domain[2], domain[3])],
                        color,
                        if kind == ChartKind::Bubble {
                            2 + super::exploration::bin(values[2], domain[4], domain[5], 6)
                        } else {
                            1
                        },
                    );
                }
            };
            let rendered = (|| -> Result<Vec<u8>> {
                fingerprint.verify()?;
                if request.coverage == PlotCoverage::Sample {
                    if request.kind == ChartKind::Line {
                        scan.sample.sort_by(|a, b| a[0].total_cmp(&b[0]));
                    }
                    for values in &scan.sample {
                        render(&mut pixels, &mut previous, *values);
                    }
                    ctx.check()?;
                    Ok(pixels.clone())
                } else {
                    let state = fold_batches(
                        plan,
                        ctx,
                        (pixels.clone(), previous),
                        move |state, frame| {
                            visit(&frame, |values| render(&mut state.0, &mut state.1, values))
                        },
                    )?;
                    fingerprint.verify()?;
                    Ok(state.0)
                }
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match rendered {
                Ok(image) => {
                    pixels = image;
                    colors.push(format!("#{:02x}{:02x}{:02x}", color[0], color[1], color[2]));
                    datasets.push(ScatterDataset {
                        source_id: format!("{}:{series_index}", source.id),
                        alias: label,
                        total_rows: scan.count,
                        paired_rows: scan.count,
                        plotted_rows: if request.coverage == PlotCoverage::Sample {
                            scan.sample.len() as u64
                        } else {
                            scan.count
                        },
                    });
                }
                Err(error) => failures.push(CatalogFailure {
                    source_id: source.id.clone(),
                    alias: label,
                    message: format!("{error:#}"),
                }),
            }
        }
        let ctx = ExecutionContext::new(request.options, cancel)?;
        let png_base64 = encode_png(&pixels, &ctx)?;
        ctx.check()?;
        Ok(PlotScatter {
            colors: Some(colors),
            x,
            y,
            coverage: request.coverage,
            png_base64,
            width: 960,
            height: 600,
            datasets,
            failures,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::{Engine, engine::general_purpose::STANDARD};

    fn request(path: PathBuf) -> ChartRequest {
        ChartRequest {
            sources: vec![projects::CatalogEntry {
                id: "data".into(),
                alias: "data".into(),
                path,
                read_options: Default::default(),
                fingerprint: None,
                database: None,
            }],
            series: vec![
                ChartSeries {
                    label: "Sales".into(),
                    x: "x".into(),
                    y: "y".into(),
                    size: None,
                },
                ChartSeries {
                    label: "Costs".into(),
                    x: "x".into(),
                    y: "cost".into(),
                    size: None,
                },
            ],
            kind: ChartKind::Scatter,
            aggregation: ChartAggregation::None,
            coverage: PlotCoverage::Full,
            options: Default::default(),
        }
    }

    #[test]
    fn chart_aggregates_finite_observations_by_x_before_drawing() -> Result<()> {
        let frame = df!("x" => [1.,1.,2.,2.,2.],"y" => [Some(2.),Some(4.),Some(6.),Some(8.),None],"cost" => [1.,1.,2.,2.,2.])?;
        let mut request = request(PathBuf::new());
        request.kind = ChartKind::Line;
        request.aggregation = ChartAggregation::Mean;
        let output = series_plan(frame.clone().lazy(), &request.series[0], &request)?.collect()?;
        assert_eq!(output.height(), 2);
        assert_eq!(
            output
                .column("__y")?
                .f64()?
                .into_no_null_iter()
                .collect::<Vec<_>>(),
            vec![3., 7.]
        );
        request.aggregation = ChartAggregation::Sum;
        let output = series_plan(frame.lazy(), &request.series[0], &request)?.collect()?;
        assert_eq!(
            output
                .column("__y")?
                .f64()?
                .into_no_null_iter()
                .collect::<Vec<_>>(),
            vec![6., 14.]
        );
        Ok(())
    }

    #[test]
    fn configured_charts_use_all_series_and_rows_with_partial_errors_and_cancellation() -> Result<()>
    {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("chart-test-{}", crate::execution::unique_id()));
        fs::create_dir_all(&root)?;
        let path = root.join("data.csv");
        let mut csv = String::from("x,y,cost\n");
        for row in 0..1200 {
            csv.push_str(&format!("{},{},{}\n", row % 12, row * 2, row * 3));
        }
        fs::write(&path, csv)?;
        let app = CassandraApp::default();
        let mut input = request(path);
        input.options.row_limit = Some(2);
        let image = app.plot_chart(input.clone(), Default::default())?;
        assert_eq!(image.datasets.len(), 2);
        assert_eq!(image.colors.as_ref().unwrap(), &vec!["#a18afa", "#59c9ed"]);
        assert!(
            image
                .datasets
                .iter()
                .all(|series| series.plotted_rows == 1200)
        );
        assert_eq!(
            &STANDARD.decode(&image.png_base64)?[..8],
            b"\x89PNG\r\n\x1a\n"
        );
        for kind in [ChartKind::Line, ChartKind::Bar] {
            input.kind = kind;
            input.aggregation = ChartAggregation::Mean;
            let image = app.plot_chart(input.clone(), Default::default())?;
            assert!(
                image
                    .datasets
                    .iter()
                    .all(|series| series.plotted_rows == 12)
            );
        }
        input.kind = ChartKind::Bubble;
        input.aggregation = ChartAggregation::None;
        for series in &mut input.series {
            series.size = Some("cost".into());
        }
        assert_eq!(
            app.plot_chart(input.clone(), Default::default())?
                .datasets
                .len(),
            2
        );
        input.series[1].y = "missing".into();
        let partial = app.plot_chart(input.clone(), Default::default())?;
        assert_eq!(partial.datasets.len(), 1);
        assert_eq!(partial.failures.len(), 1);
        let mut missing_first = input.clone();
        missing_first.series[0].y = "missing".into();
        missing_first.series[1].y = "cost".into();
        let surviving = app.plot_chart(missing_first, Default::default())?;
        assert_eq!(surviving.colors.as_ref().unwrap(), &vec!["#59c9ed"]);
        input.coverage = PlotCoverage::Sample;
        let sample = app.plot_chart(input.clone(), Default::default())?;
        assert_eq!(sample.datasets[0].plotted_rows, 1200);
        assert!(
            app.plot_chart(input, Arc::new(AtomicBool::new(true)))
                .is_err()
        );
        assert!(app.disk_frames.lock().unwrap().is_empty());
        fs::remove_dir_all(root)?;
        Ok(())
    }
}
