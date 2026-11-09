//! Native scatter rasterization keeps both data passes and plot geometry in Rust.
use super::comparison::{CatalogFailure, PlotCoverage};
use super::*;
use crate::execution::{ExecutionContext, ExecutionOptions, SourceFingerprint, fold_batches};
use base64::{Engine, engine::general_purpose::STANDARD};
use plotters::{backend::DrawingBackend, prelude::*};
use std::sync::atomic::{AtomicBool, Ordering};

const WIDTH: u32 = 960;
const HEIGHT: u32 = 600;
const LEFT: usize = 104;
const TOP: usize = 32;
const PLOT_WIDTH: usize = 808;
const PLOT_HEIGHT: usize = 484;
const SAMPLE_POINTS: usize = 50_000;
pub(super) const COLORS: [[u8; 3]; 6] = [
    [161, 138, 250],
    [89, 201, 237],
    [114, 212, 173],
    [237, 175, 105],
    [231, 144, 185],
    [184, 200, 107],
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotScatterRequest {
    pub sources: Vec<super::projects::CatalogEntry>,
    pub x: String,
    pub y: String,
    #[serde(default)]
    pub coverage: PlotCoverage,
    #[serde(default)]
    pub options: ExecutionOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScatterDataset {
    pub source_id: String,
    pub alias: String,
    pub total_rows: u64,
    pub paired_rows: u64,
    pub plotted_rows: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlotScatter {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub colors: Option<Vec<String>>,
    pub x: String,
    pub y: String,
    pub coverage: PlotCoverage,
    pub png_base64: String,
    pub width: u32,
    pub height: u32,
    pub datasets: Vec<ScatterDataset>,
    pub failures: Vec<CatalogFailure>,
}

#[derive(Default)]
struct PairScan {
    total: u64,
    paired: u64,
    sample: Vec<(f64, f64)>,
    random: u64,
    bounds: Option<[f64; 4]>,
}
impl PairScan {
    fn add(&mut self, x: f64, y: f64, sample: bool) {
        self.paired += 1;
        let b = self.bounds.get_or_insert([x, x, y, y]);
        b[0] = b[0].min(x);
        b[1] = b[1].max(x);
        b[2] = b[2].min(y);
        b[3] = b[3].max(y);
        if sample {
            if self.sample.len() < SAMPLE_POINTS {
                self.sample.push((x, y));
            } else {
                self.random ^= self.random << 13;
                self.random ^= self.random >> 7;
                self.random ^= self.random << 17;
                let index = self.random % self.paired;
                if index < SAMPLE_POINTS as u64 {
                    self.sample[index as usize] = (x, y);
                }
            }
        }
    }
}

fn prepare(
    source: &super::projects::CatalogEntry,
    request: &PlotScatterRequest,
    cancel: Arc<AtomicBool>,
) -> Result<(ExecutionContext, LazyFrame, SourceFingerprint)> {
    let fingerprint = SourceFingerprint::read(&source.path)?;
    if source
        .fingerprint
        .as_ref()
        .is_some_and(|expected| expected != &fingerprint)
    {
        bail!("Source changed. Refresh it before plotting.");
    }
    let mut options = request.options.clone();
    options.row_limit = None;
    options.source_snapshots.clear();
    options
        .source_options
        .insert(source.path.clone(), source.read_options.clone());
    let ctx = ExecutionContext::new(options, cancel)?;
    let plan = crate::execution::source::prepare(&source.path, &ctx)?;
    let schema = plan.clone().collect_schema()?;
    for name in [&request.x, &request.y] {
        if !schema
            .get(name)
            .is_some_and(crate::core::schema::is_numeric_dtype)
        {
            bail!("Numeric feature {name} is unavailable");
        }
    }
    Ok((
        ctx,
        plan.select([
            col(&request.x).cast(DataType::Float64).alias("__x"),
            col(&request.y).cast(DataType::Float64).alias("__y"),
        ]),
        fingerprint,
    ))
}

fn pairs(frame: &DataFrame, mut accept: impl FnMut(f64, f64)) -> Result<()> {
    for (x, y) in frame
        .column("__x")?
        .f64()?
        .iter()
        .zip(frame.column("__y")?.f64()?.iter())
    {
        if let (Some(x), Some(y)) = (x, y)
            && x.is_finite()
            && y.is_finite()
        {
            accept(x, y);
        }
    }
    Ok(())
}

fn point(pixels: &mut [u8], x: f64, y: f64, bounds: [f64; 4], color: [u8; 3]) {
    let px = LEFT + super::exploration::bin(x, bounds[0], bounds[1], PLOT_WIDTH);
    let py = TOP + PLOT_HEIGHT - 1 - super::exploration::bin(y, bounds[2], bounds[3], PLOT_HEIGHT);
    for (dx, dy) in [(0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)] {
        let xx = px
            .saturating_add_signed(dx)
            .clamp(LEFT, LEFT + PLOT_WIDTH - 1);
        let yy = py
            .saturating_add_signed(dy)
            .clamp(TOP, TOP + PLOT_HEIGHT - 1);
        let offset = (yy * WIDTH as usize + xx) * 3;
        for c in 0..3 {
            pixels[offset + c] = ((pixels[offset + c] as u16 + color[c] as u16 * 3) / 4) as u8;
        }
    }
}

pub(super) fn axes(bounds: [f64; 4], x: &str, y: &str) -> Result<Vec<u8>> {
    let mut pixels = vec![0; WIDTH as usize * HEIGHT as usize * 3];
    {
        let root = BitMapBackend::with_buffer(&mut pixels, (WIDTH, HEIGHT)).into_drawing_area();
        root.fill(&RGBColor(25, 27, 34))
            .map_err(|e| anyhow!("Drawing plot: {e}"))?;
        let color = RGBColor(146, 148, 163);
        let font = ("sans-serif", 20).into_font().color(&color);
        for step in 0..=4 {
            let f = step as f64 / 4.;
            let xx = LEFT as i32 + (f * (PLOT_WIDTH - 1) as f64) as i32;
            let yy = (TOP + PLOT_HEIGHT - 1) as i32 - (f * (PLOT_HEIGHT - 1) as f64) as i32;
            root.draw(&PathElement::new(
                vec![(xx, TOP as i32), (xx, (TOP + PLOT_HEIGHT) as i32)],
                RGBColor(41, 43, 53),
            ))
            .map_err(|e| anyhow!("Drawing axes: {e}"))?;
            root.draw(&PathElement::new(
                vec![(LEFT as i32, yy), ((LEFT + PLOT_WIDTH) as i32, yy)],
                RGBColor(41, 43, 53),
            ))
            .map_err(|e| anyhow!("Drawing axes: {e}"))?;
            root.draw_text(
                &format!("{:.2e}", super::exploration::edge(bounds[0], bounds[1], f)),
                &font,
                (xx - 40, (TOP + PLOT_HEIGHT + 12) as i32),
            )
            .map_err(|e| anyhow!("Drawing labels: {e}"))?;
            root.draw_text(
                &format!("{:.2e}", super::exploration::edge(bounds[2], bounds[3], f)),
                &font,
                (3, yy - 9),
            )
            .map_err(|e| anyhow!("Drawing labels: {e}"))?;
        }
        let label = |name: &str| name.chars().take(80).collect::<String>();
        root.draw_text(&label(x), &font, (LEFT as i32, HEIGHT as i32 - 25))
            .map_err(|e| anyhow!("Drawing labels: {e}"))?;
        root.draw_text(&label(y), &font, (LEFT as i32, 7))
            .map_err(|e| anyhow!("Drawing labels: {e}"))?;
    }
    Ok(pixels)
}

pub(super) fn encode_png(pixels: &[u8], ctx: &ExecutionContext) -> Result<String> {
    let path = ctx.workspace.path.join("plot.png");
    let mut bitmap = BitMapBackend::new(&path, (WIDTH, HEIGHT));
    bitmap
        .blit_bitmap((0, 0), (WIDTH, HEIGHT), pixels)
        .map_err(|e| anyhow!("Encoding plot: {e}"))?;
    bitmap
        .present()
        .map_err(|e| anyhow!("Encoding plot: {e}"))?;
    drop(bitmap);
    ctx.check()?;
    Ok(STANDARD.encode(fs::read(path)?))
}

impl CassandraApp {
    pub fn plot_scatter(
        &self,
        request: PlotScatterRequest,
        cancel: Arc<AtomicBool>,
    ) -> Result<PlotScatter> {
        request.options.validate()?;
        if request.sources.is_empty()
            || request.sources.len() > 6
            || request.x.is_empty()
            || request.y.is_empty()
            || request.x == request.y
        {
            bail!("Choose one to six datasets and two distinct numeric features");
        }
        let sample = request.coverage == PlotCoverage::Sample;
        let mut failures = vec![];
        let mut scans = vec![];
        let mut domain: Option<[f64; 4]> = None;
        for (index, source) in request.sources.iter().enumerate() {
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            let scan = (|| -> Result<_> {
                let (ctx, plan, fingerprint) = prepare(source, &request, cancel.clone())?;
                let scan = fold_batches(
                    plan,
                    &ctx,
                    PairScan {
                        random: 42,
                        ..Default::default()
                    },
                    move |scan, frame| {
                        scan.total += frame.height() as u64;
                        pairs(&frame, |x, y| scan.add(x, y, sample))
                    },
                )?;
                fingerprint.verify()?;
                Ok((scan, fingerprint))
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match scan {
                Ok((scan, fingerprint)) => {
                    let bounds = if sample {
                        scan.sample
                            .iter()
                            .fold(None, |domain: Option<[f64; 4]>, &(x, y)| {
                                Some(match domain {
                                    None => [x, x, y, y],
                                    Some(b) => [b[0].min(x), b[1].max(x), b[2].min(y), b[3].max(y)],
                                })
                            })
                    } else {
                        scan.bounds
                    };
                    if let Some(b) = bounds {
                        domain = Some(match domain {
                            None => b,
                            Some(d) => [
                                d[0].min(b[0]),
                                d[1].max(b[1]),
                                d[2].min(b[2]),
                                d[3].max(b[3]),
                            ],
                        });
                    }
                    scans.push((index, source, scan, fingerprint));
                }
                Err(error) => failures.push(CatalogFailure {
                    source_id: source.id.clone(),
                    alias: source.alias.clone(),
                    message: format!("{error:#}"),
                }),
            }
        }
        let mut domain = domain.unwrap_or([0., 1., 0., 1.]);
        (domain[0], domain[1]) = super::exploration::bounds(Some(domain[0]), Some(domain[1]));
        (domain[2], domain[3]) = super::exploration::bounds(Some(domain[2]), Some(domain[3]));
        let mut pixels = axes(domain, &request.x, &request.y)?;
        let mut datasets = vec![];
        for (index, source, scan, fingerprint) in scans {
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            let color = COLORS[index];
            let rendered = if sample {
                for &(x, y) in &scan.sample {
                    point(&mut pixels, x, y, domain, color);
                }
                Ok((pixels.clone(), scan.sample.len() as u64))
            } else {
                (|| -> Result<_> {
                    fingerprint.verify()?;
                    let (ctx, plan, actual) = prepare(source, &request, cancel.clone())?;
                    let rendered =
                        fold_batches(plan, &ctx, (pixels.clone(), 0u64), move |state, frame| {
                            pairs(&frame, |x, y| {
                                point(&mut state.0, x, y, domain, color);
                                state.1 += 1;
                            })
                        })?;
                    actual.verify()?;
                    fingerprint.verify()?;
                    Ok(rendered)
                })()
            };
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match rendered {
                Ok((image, plotted_rows)) => {
                    pixels = image;
                    datasets.push(ScatterDataset {
                        source_id: source.id.clone(),
                        alias: source.alias.clone(),
                        total_rows: scan.total,
                        paired_rows: scan.paired,
                        plotted_rows,
                    });
                }
                Err(error) => failures.push(CatalogFailure {
                    source_id: source.id.clone(),
                    alias: source.alias.clone(),
                    message: format!("{error:#}"),
                }),
            }
        }
        let ctx = ExecutionContext::new(request.options.clone(), cancel.clone())?;
        let png_base64 = encode_png(&pixels, &ctx)?;
        check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
        Ok(PlotScatter {
            colors: None,
            x: request.x,
            y: request.y,
            coverage: request.coverage,
            png_base64,
            width: WIDTH,
            height: HEIGHT,
            datasets,
            failures,
        })
    }
}
