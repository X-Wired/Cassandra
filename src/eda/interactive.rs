use anyhow::Result;
use log::info;
use polars::prelude::*;
use std::{fs, path::Path};

use super::html::escape;
use super::stats::{compute_correlation_details, compute_numeric_stats, is_numeric_dtype};

/// Generates a self-contained HTML dashboard with responsive, hoverable SVG charts.
pub fn generate_interactive_report(df: &DataFrame, output_file: &Path) -> Result<()> {
    let (rows, cols) = df.shape();
    let mut numeric = Vec::new();
    for name in df.get_column_names() {
        let column = df.column(name)?;
        if is_numeric_dtype(column.dtype()) {
            if let Some(stats) = compute_numeric_stats(column) {
                numeric.push(stats);
            }
        }
    }
    let mut html = String::from(
        r#"<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Cassandra Interactive EDA</title>
<style>
:root{color-scheme:dark;--bg:#0f172a;--panel:#1e293b;--line:#334155;--text:#f8fafc;--muted:#94a3b8;--blue:#38bdf8;--violet:#818cf8}
*{box-sizing:border-box}body{margin:0;padding:clamp(1rem,4vw,3rem);font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--text)}
main{max-width:1200px;margin:auto}h1{color:var(--blue)}.muted{color:var(--muted)}.card{background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:clamp(1rem,3vw,1.6rem);margin:1.2rem 0}
.chart{width:100%;overflow-x:auto}.chart svg{width:100%;height:auto;min-width:420px}.chart text{fill:var(--muted);font:12px system-ui,sans-serif}
.cell,.bar{cursor:pointer}.cell:hover,.bar:hover{opacity:.72}.legend{display:flex;gap:1rem;color:var(--muted)}.legend i{display:inline-block;width:.7rem;height:.7rem;margin-right:.35rem;background:var(--blue)}.legend .m i{background:var(--violet)}
#search{background:#0f172a;border:1px solid var(--line);color:var(--text);padding:.6rem;border-radius:6px;width:min(100%,360px)}
</style></head><body><main><h1>Cassandra Interactive EDA Dashboard</h1>
<p class="muted">Dataset: ROWS rows · COLS columns · charts are embedded in this file</p>
<section class="card"><h2>Feature central tendencies</h2><input id="search" type="search" placeholder="Filter numeric columns" aria-label="Filter numeric columns">
<p class="legend"><span><i></i>Mean</span><span class="m"><i></i>Median</span></p><div class="chart" id="means"></div></section>
<section class="card"><h2>Correlation matrix</h2><div class="chart" id="correlations"></div></section>
<script>
document.getElementById('search').addEventListener('input',function(){var q=this.value.toLowerCase();document.querySelectorAll('[data-name]').forEach(function(e){e.style.display=e.dataset.name.toLowerCase().includes(q)?'':'none'})});
</script></main></body></html>"#,
    );
    html = html.replace("\\\"", "\"");
    html = html
        .replace("ROWS", &rows.to_string())
        .replace("COLS", &cols.to_string());
    let max = numeric
        .iter()
        .map(|s| s.mean.abs().max(s.median.abs()))
        .fold(0.0, f64::max)
        .max(1.0);
    if numeric.is_empty() {
        html = html.replace(
            "<div class=\"chart\" id=\"means\"></div>",
            "<p>No numeric columns to chart.</p>",
        );
    } else {
        let width = 900.0;
        let left = 190.0;
        let chart_width = width - left - 20.0;
        let height = (numeric.len() as f64 * 52.0 + 20.0).max(280.0);
        let mut svg = format!(
            "<svg viewBox=\"0 0 {width} {height}\" role=\"img\" aria-label=\"Mean and median by column\">"
        );
        for (i, s) in numeric.iter().enumerate() {
            let y = 12.0 + i as f64 * 52.0;
            svg.push_str(&format!(
                "<g data-name=\"{}\"><text x=\"{}\" y=\"{}\" text-anchor=\"end\">{}</text>",
                escape(&s.name),
                left - 10.0,
                y + 27.0,
                escape(&s.name)
            ));
            svg.push_str(&format!("<rect class=\"bar\" x=\"{left}\" y=\"{y}\" width=\"{}\" height=\"18\" rx=\"3\" fill=\"#38bdf8\"><title>{}: mean {:.5}</title></rect>",(s.mean.abs()/max*chart_width).max(1.0),escape(&s.name),s.mean));
            svg.push_str(&format!("<rect class=\"bar\" x=\"{left}\" y=\"{}\" width=\"{}\" height=\"18\" rx=\"3\" fill=\"#818cf8\"><title>{}: median {:.5}</title></rect>",y+21.0,(s.median.abs()/max*chart_width).max(1.0),escape(&s.name),s.median));
            svg.push_str("</g>");
        }
        svg.push_str("</svg>");
        html = html.replace(
            "<div class=\"chart\" id=\"means\"></div>",
            &format!("<div class=\"chart\" id=\"means\">{svg}</div>"),
        );
    }
    if let Some(correlation) = compute_correlation_details(df) {
        let labels = &correlation.columns;
        let matrix = &correlation.values;
        let n = labels.len();
        let cell = (600.0 / n as f64).clamp(24.0, 46.0);
        let left = 150.0;
        let top = 45.0;
        let width = left + n as f64 * cell + 15.0;
        let height = top + n as f64 * cell + 20.0;
        let mut svg = format!(
            "<svg viewBox=\"0 0 {width} {height}\" role=\"img\" aria-label=\"Correlation heatmap\">"
        );
        for i in 0..n {
            svg.push_str(&format!(
                "<text x=\"{}\" y=\"{}\" text-anchor=\"end\">{}</text>",
                left - 8.0,
                top + i as f64 * cell + cell * 0.65,
                escape(&labels[i])
            ));
            svg.push_str(&format!("<text x=\"{}\" y=\"18\" text-anchor=\"start\" transform=\"rotate(-35 {} 18)\">{}</text>",left+i as f64*cell+4.0,left+i as f64*cell+4.0,escape(&labels[i])));
            for j in 0..n {
                let v = matrix[i][j];
                if !correlation.defined[i][j] {
                    svg.push_str(&format!(
                        "<text x=\"{}\" y=\"{}\">N/A</text>",
                        left + j as f64 * cell,
                        top + i as f64 * cell + cell * 0.65
                    ));
                    continue;
                }
                let p = ((v + 1.0) / 2.0).clamp(0.0, 1.0);
                let (r, g, b) = (
                    248.0 * (1.0 - p) + 56.0 * p,
                    113.0 * (1.0 - p) + 189.0 * p,
                    113.0 * (1.0 - p) + 248.0 * p,
                );
                svg.push_str(&format!("<rect class=\"cell\" x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" rx=\"2\" fill=\"rgb({:.0},{:.0},{:.0})\"><title>{} × {}: {:.3}</title></rect>",left+j as f64*cell,top+i as f64*cell,cell-2.0,cell-2.0,r,g,b,escape(&labels[i]),escape(&labels[j]),v));
            }
        }
        svg.push_str("</svg>");
        html = html.replace(
            "<div class=\"chart\" id=\"correlations\"></div>",
            &format!("<div class=\"chart\" id=\"correlations\">{svg}</div>"),
        );
    } else {
        html = html.replace(
            "<div class=\"chart\" id=\"correlations\"></div>",
            "<p>At least two numeric columns are needed for correlations.</p>",
        );
    }
    if let Some(parent) = output_file.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(output_file, html)?;
    info!(
        "Saved self-contained interactive report to {}",
        output_file.display()
    );
    Ok(())
}
