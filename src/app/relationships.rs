//! Full-input point/line plots with bounded raster output and two streaming passes.
use super::*;
use super::{
    comparison::{CatalogFailure, PlotCoverage},
    scatter::{PlotScatter, PlotScatterRequest, ScatterDataset},
};
use crate::execution::{ExecutionContext, ExecutionOptions, SourceFingerprint, fold_batches};
use plotters::prelude::*;
use std::collections::HashSet;
use std::sync::atomic::AtomicBool;

const WIDTH: usize = 960;
const HEIGHT: usize = 600;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationshipKind {
    Scatter,
    Bubble,
    Pairplot,
    Parallel,
    Sequence,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelationshipRequest {
    pub sources: Vec<projects::CatalogEntry>,
    pub kind: RelationshipKind,
    pub features: Vec<String>,
    #[serde(default)]
    pub options: ExecutionOptions,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelationshipPlot {
    #[serde(flatten)]
    pub image: PlotScatter,
    pub kind: RelationshipKind,
    pub features: Vec<String>,
}

#[derive(Clone, Copy)]
pub(super) struct Area {
    pub x: usize,
    pub y: usize,
    pub width: usize,
    pub height: usize,
}
fn area(kind: RelationshipKind, size: usize, row: usize, column: usize) -> Area {
    if kind != RelationshipKind::Pairplot {
        return Area {
            x: 104,
            y: 32,
            width: 808,
            height: 484,
        };
    }
    let width = (856 - (size - 1) * 12) / size;
    let height = (500 - (size - 1) * 12) / size;
    Area {
        x: 56 + column * (width + 12),
        y: 32 + row * (height + 12),
        width,
        height,
    }
}
pub(super) fn pixel(pixels: &mut [u8], x: usize, y: usize, color: [u8; 3], opacity: u16) {
    if x >= WIDTH || y >= HEIGHT {
        return;
    }
    let offset = (y * WIDTH + x) * 3;
    for channel in 0..3 {
        pixels[offset + channel] = ((pixels[offset + channel] as u16 * (8 - opacity)
            + color[channel] as u16 * opacity)
            / 8) as u8;
    }
}
pub(super) fn line(pixels: &mut [u8], from: (usize, usize), to: (usize, usize), color: [u8; 3]) {
    let (mut x, mut y) = (from.0 as i32, from.1 as i32);
    let (tx, ty) = (to.0 as i32, to.1 as i32);
    let dx = (tx - x).abs();
    let sx = if x < tx { 1 } else { -1 };
    let dy = -(ty - y).abs();
    let sy = if y < ty { 1 } else { -1 };
    let mut error = dx + dy;
    loop {
        pixel(pixels, x as usize, y as usize, color, 2);
        if x == tx && y == ty {
            break;
        }
        let next = error * 2;
        if next >= dy {
            error += dy;
            x += sx;
        }
        if next <= dx {
            error += dx;
            y += sy;
        }
    }
}
fn position(value: f64, range: (f64, f64), bins: usize) -> usize {
    super::exploration::bin(value, range.0, range.1, bins)
}
pub(super) fn point(
    pixels: &mut [u8],
    area: Area,
    value: (f64, f64),
    ranges: [(f64, f64); 2],
    color: [u8; 3],
    radius: usize,
) {
    let x = area.x + position(value.0, ranges[0], area.width);
    let y = area.y + area.height - 1 - position(value.1, ranges[1], area.height);
    for yy in y.saturating_sub(radius).max(area.y)..=(y + radius).min(area.y + area.height - 1) {
        for xx in x.saturating_sub(radius).max(area.x)..=(x + radius).min(area.x + area.width - 1) {
            if xx.abs_diff(x).pow(2) + yy.abs_diff(y).pow(2) <= radius.pow(2).max(1) {
                pixel(pixels, xx, yy, color, 3);
            }
        }
    }
}
fn valid(values: &[Option<f64>], kind: RelationshipKind) -> bool {
    match kind {
        RelationshipKind::Pairplot => values.iter().flatten().count() >= 2,
        RelationshipKind::Parallel => values
            .windows(2)
            .any(|pair| pair.iter().all(Option::is_some)),
        _ => values.iter().all(Option::is_some),
    }
}
fn visit(frame: &DataFrame, mut accept: impl FnMut(&[Option<f64>])) -> Result<()> {
    let columns = frame
        .columns()
        .iter()
        .map(|column| column.f64())
        .collect::<PolarsResult<Vec<_>>>()?;
    let mut values = [None; 4];
    for row in 0..frame.height() {
        for (index, column) in columns.iter().enumerate() {
            values[index] = column.get(row).filter(|value| value.is_finite());
        }
        accept(&values[..columns.len()]);
    }
    Ok(())
}
fn axes(
    kind: RelationshipKind,
    features: &[String],
    ranges: &[(f64, f64)],
    rows: u64,
) -> Result<Vec<u8>> {
    if kind == RelationshipKind::Bubble {
        return super::scatter::axes(
            [ranges[0].0, ranges[0].1, ranges[1].0, ranges[1].1],
            &features[0],
            &features[1],
        );
    }
    if kind == RelationshipKind::Sequence {
        return super::scatter::axes(
            [
                0.,
                rows.saturating_sub(1).max(1) as f64,
                ranges[0].0,
                ranges[0].1,
            ],
            "Row index",
            &features[0],
        );
    }
    let mut pixels = vec![0; WIDTH * HEIGHT * 3];
    {
        let root = BitMapBackend::with_buffer(&mut pixels, (WIDTH as u32, HEIGHT as u32))
            .into_drawing_area();
        root.fill(&RGBColor(25, 27, 34))
            .map_err(|e| anyhow!("Drawing plot: {e}"))?;
        let color = RGBColor(180, 176, 194);
        let font = ("sans-serif", 15).into_font().color(&color);
        if kind == RelationshipKind::Pairplot {
            for row in 0..features.len() {
                for column in 0..features.len() {
                    let panel = area(kind, features.len(), row, column);
                    root.draw(&Rectangle::new(
                        [
                            (panel.x as i32, panel.y as i32),
                            (
                                (panel.x + panel.width) as i32,
                                (panel.y + panel.height) as i32,
                            ),
                        ],
                        RGBColor(52, 54, 65),
                    ))
                    .map_err(|e| anyhow!("Drawing plot: {e}"))?;
                    if row == column {
                        root.draw_text(
                            &features[row].chars().take(22).collect::<String>(),
                            &font,
                            (panel.x as i32 + 5, panel.y as i32 + 6),
                        )
                        .map_err(|e| anyhow!("Drawing labels: {e}"))?;
                    }
                    if row == features.len() - 1 {
                        root.draw_text(
                            &features[column].chars().take(22).collect::<String>(),
                            &font,
                            (panel.x as i32, (panel.y + panel.height + 7) as i32),
                        )
                        .map_err(|e| anyhow!("Drawing labels: {e}"))?;
                    }
                }
            }
        } else {
            let panel = area(kind, features.len(), 0, 0);
            for (index, feature) in features.iter().enumerate() {
                let x = panel.x + index * (panel.width - 1) / (features.len() - 1);
                root.draw(&PathElement::new(
                    vec![
                        (x as i32, panel.y as i32),
                        (x as i32, (panel.y + panel.height) as i32),
                    ],
                    RGBColor(65, 67, 80),
                ))
                .map_err(|e| anyhow!("Drawing axes: {e}"))?;
                for (value, y) in [
                    (ranges[index].1, panel.y + 2),
                    (ranges[index].0, panel.y + panel.height - 18),
                ] {
                    root.draw_text(&format!("{value:.3e}"), &font, (x as i32 - 25, y as i32))
                        .map_err(|e| anyhow!("Drawing labels: {e}"))?;
                }
                root.draw_text(
                    &feature.chars().take(22).collect::<String>(),
                    &font,
                    (x as i32 - 30, (panel.y + panel.height + 14) as i32),
                )
                .map_err(|e| anyhow!("Drawing labels: {e}"))?;
            }
        }
    }
    Ok(pixels)
}

impl CassandraApp {
    pub fn plot_relationship(
        &self,
        request: RelationshipRequest,
        cancel: Arc<AtomicBool>,
    ) -> Result<RelationshipPlot> {
        request.options.validate()?;
        let required = match request.kind {
            RelationshipKind::Sequence => 1..=1,
            RelationshipKind::Bubble => 3..=3,
            RelationshipKind::Scatter => 2..=2,
            _ => 2..=4,
        };
        let unique = request.features.iter().collect::<HashSet<_>>();
        if !required.contains(&request.features.len())
            || unique.len() != request.features.len()
            || request.sources.is_empty()
            || request.sources.len() > 6
        {
            bail!("Choose compatible numeric features and one to six datasets");
        }
        if request.kind == RelationshipKind::Scatter {
            let image = self.plot_scatter(
                PlotScatterRequest {
                    sources: request.sources,
                    x: request.features[0].clone(),
                    y: request.features[1].clone(),
                    coverage: PlotCoverage::Full,
                    options: request.options,
                },
                cancel,
            )?;
            return Ok(RelationshipPlot {
                image,
                kind: request.kind,
                features: request.features,
            });
        }
        let mut failures = vec![];
        let mut prepared = vec![];
        let mut domains: Vec<Option<(f64, f64)>> = vec![None; request.features.len()];
        let kind = request.kind;
        for (index, source) in request.sources.iter().enumerate() {
            let loaded = (|| -> Result<_> {
                let fingerprint = SourceFingerprint::read(&source.path)?;
                if source
                    .fingerprint
                    .as_ref()
                    .is_some_and(|expected| expected != &fingerprint)
                {
                    bail!("Source changed. Refresh it before plotting");
                }
                source.read_options.validate()?;
                let mut options = request.options.clone();
                options.row_limit = None;
                options.source_snapshots.clear();
                options
                    .source_options
                    .insert(source.path.clone(), source.read_options.clone());
                let ctx = ExecutionContext::new(options, cancel.clone())?;
                ctx.check()?;
                let mut plan = crate::execution::source::prepare(&source.path, &ctx)?;
                let schema = plan.collect_schema()?;
                for feature in &request.features {
                    if !schema
                        .get(feature)
                        .is_some_and(crate::core::schema::is_numeric_dtype)
                    {
                        bail!("Numeric feature {feature} is unavailable");
                    }
                }
                let plan = plan.select(
                    request
                        .features
                        .iter()
                        .map(|name| col(name).cast(DataType::Float64))
                        .collect::<Vec<_>>(),
                );
                let (rows, valid_rows, bounds) = fold_batches(
                    plan.clone(),
                    &ctx,
                    (0u64, 0u64, vec![None::<(f64, f64)>; request.features.len()]),
                    move |state, frame| {
                        state.0 += frame.height() as u64;
                        visit(&frame, |values| {
                            if valid(values, kind) {
                                state.1 += 1;
                            }
                            for (index, value) in values.iter().enumerate() {
                                if let Some(value) = value {
                                    state.2[index] =
                                        Some(state.2[index].map_or((*value, *value), |(a, b)| {
                                            (a.min(*value), b.max(*value))
                                        }));
                                }
                            }
                        })
                    },
                )?;
                fingerprint.verify()?;
                Ok((ctx, plan, fingerprint, rows, valid_rows, bounds))
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match loaded {
                Ok((ctx, plan, fingerprint, rows, valid_rows, bounds)) => {
                    for (index, range) in bounds.into_iter().enumerate() {
                        if let Some((a, b)) = range {
                            domains[index] = Some(
                                domains[index]
                                    .map_or((a, b), |(low, high)| (low.min(a), high.max(b))),
                            );
                        }
                    }
                    prepared.push((index, source, ctx, plan, fingerprint, rows, valid_rows));
                }
                Err(error) => failures.push(CatalogFailure {
                    source_id: source.id.clone(),
                    alias: source.alias.clone(),
                    message: format!("{error:#}"),
                }),
            }
        }
        let ranges = domains
            .into_iter()
            .map(|range| super::exploration::bounds(range.map(|v| v.0), range.map(|v| v.1)))
            .collect::<Vec<_>>();
        let total_rows = prepared.iter().map(|item| item.5).max().unwrap_or(1);
        let mut pixels = axes(kind, &request.features, &ranges, total_rows)?;
        let mut datasets = vec![];
        for (index, source, ctx, plan, fingerprint, rows, valid_rows) in prepared {
            let color = super::scatter::COLORS[index];
            let ranges_for_batch = ranges.clone();
            let rendered = (|| -> Result<_> {
                fingerprint.verify()?;
                let state = fold_batches(
                    plan,
                    &ctx,
                    (
                        pixels.clone(),
                        0u64,
                        0u64,
                        None::<(usize, usize)>,
                        vec![vec![0u64; 32]; request.features.len()],
                    ),
                    move |state, frame| {
                        visit(&frame, |values| {
                            let row = state.2;
                            state.2 += 1;
                            if kind == RelationshipKind::Pairplot {
                                for (index, value) in values.iter().enumerate() {
                                    if let Some(value) = value {
                                        state.4[index]
                                            [position(*value, ranges_for_batch[index], 32)] += 1;
                                    }
                                }
                            }
                            if !valid(values, kind) {
                                if kind == RelationshipKind::Sequence {
                                    state.3 = None;
                                }
                                return;
                            }
                            state.1 += 1;
                            let panel = area(kind, values.len(), 0, 0);
                            match kind {
                                RelationshipKind::Bubble => point(
                                    &mut state.0,
                                    panel,
                                    (values[0].unwrap(), values[1].unwrap()),
                                    [ranges_for_batch[0], ranges_for_batch[1]],
                                    color,
                                    2 + position(values[2].unwrap(), ranges_for_batch[2], 6),
                                ),
                                RelationshipKind::Pairplot => {
                                    for (y, b) in values.iter().enumerate() {
                                        for (x, a) in values.iter().enumerate() {
                                            if x != y
                                                && let (Some(a), Some(b)) = (a, b)
                                            {
                                                point(
                                                    &mut state.0,
                                                    area(kind, values.len(), y, x),
                                                    (*a, *b),
                                                    [ranges_for_batch[x], ranges_for_batch[y]],
                                                    color,
                                                    1,
                                                );
                                            }
                                        }
                                    }
                                }
                                RelationshipKind::Parallel => {
                                    for index in 0..values.len() - 1 {
                                        if let (Some(a), Some(b)) =
                                            (values[index], values[index + 1])
                                        {
                                            let a = (
                                                panel.x
                                                    + index * (panel.width - 1)
                                                        / (values.len() - 1),
                                                panel.y + panel.height
                                                    - 1
                                                    - position(
                                                        a,
                                                        ranges_for_batch[index],
                                                        panel.height,
                                                    ),
                                            );
                                            let b = (
                                                panel.x
                                                    + (index + 1) * (panel.width - 1)
                                                        / (values.len() - 1),
                                                panel.y + panel.height
                                                    - 1
                                                    - position(
                                                        b,
                                                        ranges_for_batch[index + 1],
                                                        panel.height,
                                                    ),
                                            );
                                            line(&mut state.0, a, b, color);
                                        }
                                    }
                                }
                                RelationshipKind::Sequence => {
                                    let next = (
                                        panel.x
                                            + position(
                                                row as f64,
                                                (0., total_rows.saturating_sub(1).max(1) as f64),
                                                panel.width,
                                            ),
                                        panel.y + panel.height
                                            - 1
                                            - position(
                                                values[0].unwrap(),
                                                ranges_for_batch[0],
                                                panel.height,
                                            ),
                                    );
                                    if let Some(previous) = state.3 {
                                        line(&mut state.0, previous, next, color);
                                    }
                                    pixel(&mut state.0, next.0, next.1, color, 6);
                                    state.3 = Some(next);
                                }
                                RelationshipKind::Scatter => {}
                            }
                        })
                    },
                )?;
                fingerprint.verify()?;
                Ok(state)
            })();
            check_cancelled(&|| cancel.load(Ordering::Relaxed))?;
            match rendered {
                Ok((mut image, plotted_rows, _, _, histograms)) => {
                    if kind == RelationshipKind::Pairplot {
                        for (index, histogram) in histograms.iter().enumerate() {
                            let panel = area(kind, ranges.len(), index, index);
                            let max = histogram.iter().copied().max().unwrap_or(1).max(1);
                            for (bin, count) in histogram.iter().enumerate() {
                                let height = (count.saturating_mul((panel.height - 25) as u64)
                                    / max) as usize;
                                for y in panel.y + panel.height - height..panel.y + panel.height {
                                    for x in panel.x + bin * panel.width / 32
                                        ..panel.x + (bin + 1) * panel.width / 32
                                    {
                                        pixel(&mut image, x, y, color, 4);
                                    }
                                }
                            }
                        }
                    }
                    pixels = image;
                    datasets.push(ScatterDataset {
                        source_id: source.id.clone(),
                        alias: source.alias.clone(),
                        total_rows: rows,
                        paired_rows: valid_rows,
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
        let ctx = ExecutionContext::new(request.options, cancel)?;
        let png_base64 = super::scatter::encode_png(&pixels, &ctx)?;
        Ok(RelationshipPlot {
            image: PlotScatter {
                colors: None,
                x: request.features[0].clone(),
                y: request
                    .features
                    .get(1)
                    .unwrap_or(&request.features[0])
                    .clone(),
                coverage: PlotCoverage::Full,
                png_base64,
                width: WIDTH as u32,
                height: HEIGHT as u32,
                datasets,
                failures,
            },
            kind,
            features: request.features,
        })
    }
}
