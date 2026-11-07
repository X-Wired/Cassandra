use anyhow::{Result, anyhow};
use log::info;
use polars::prelude::*;
use std::fs::File;
use std::io::Write;
use std::path::Path;

use super::html::escape;
use super::stats::{
    compute_categorical_stats, compute_correlation_details, compute_numeric_stats, format_metric,
    is_numeric_dtype,
};

/// Generate a comprehensive, standalone HTML EDA report
pub fn generate_automated_report(df: &DataFrame, output_file: &Path) -> Result<()> {
    info!("Generating automated HTML EDA report...");

    let (rows, cols) = df.shape();
    let col_names = df.get_column_names();

    // Summary calculations
    let total_cells = rows * cols;
    let mut total_nulls = 0;
    let mut num_stats = Vec::new();
    let mut cat_stats = Vec::new();
    let mut col_overviews = Vec::new();

    for name in col_names {
        if let Ok(col) = df.column(name) {
            let null_cnt = col.null_count();
            total_nulls += null_cnt;
            let missing_pct = if rows > 0 {
                (null_cnt as f64 / rows as f64) * 100.0
            } else {
                0.0
            };
            let dtype = format!("{:?}", col.dtype());

            if is_numeric_dtype(col.dtype()) {
                if let Some(s) = compute_numeric_stats(col) {
                    num_stats.push(s);
                }
            } else if let Some(s) = compute_categorical_stats(col) {
                cat_stats.push(s);
            }

            col_overviews.push((name.to_string(), dtype, null_cnt, missing_pct));
        }
    }

    let duplicate_rows =
        match df.unique::<Vec<String>, String>(None, UniqueKeepStrategy::First, None) {
            Ok(u) => rows.saturating_sub(u.height()),
            Err(_) => 0,
        };

    let missing_cell_pct = if total_cells > 0 {
        (total_nulls as f64 / total_cells as f64) * 100.0
    } else {
        0.0
    };

    let correlation_data = compute_correlation_details(df);

    // Build HTML string
    let mut html = String::new();
    html.push_str("<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n");
    html.push_str("<meta charset=\"UTF-8\">\n");
    html.push_str("<meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n");
    html.push_str("<title>Cassandra EDA Report</title>\n");
    html.push_str("<style>\n");
    html.push_str(r#"
        :root {
            --bg: #0f172a;
            --surface: #1e293b;
            --surface-hover: #334155;
            --border: #334155;
            --text-main: #f8fafc;
            --text-muted: #94a3b8;
            --primary: #38bdf8;
            --accent: #818cf8;
            --success: #34d399;
            --warning: #fbbf24;
            --danger: #f87171;
        }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            background-color: var(--bg);
            color: var(--text-main);
            line-height: 1.6;
            padding: 2.5rem 1.5rem;
        }
        .container { max-width: 1200px; margin: 0 auto; }
        header {
            margin-bottom: 2.5rem;
            border-bottom: 1px solid var(--border);
            padding-bottom: 1.5rem;
        }
        h1 { font-size: 2.25rem; font-weight: 700; color: var(--primary); margin-bottom: 0.5rem; }
        .subtitle { color: var(--text-muted); font-size: 1.1rem; }
        .grid-cards {
            display: grid;
            grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
            gap: 1.25rem;
            margin-bottom: 2.5rem;
        }
        .card {
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 0.75rem;
            padding: 1.25rem;
            display: flex;
            flex-direction: column;
        }
        .card-label { font-size: 0.875rem; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.05em; }
        .card-val { font-size: 2rem; font-weight: 700; color: var(--text-main); margin-top: 0.35rem; }
        .section {
            background: var(--surface);
            border: 1px solid var(--border);
            border-radius: 0.75rem;
            padding: 1.75rem;
            margin-bottom: 2.5rem;
        }
        h2 { font-size: 1.4rem; font-weight: 600; color: var(--primary); margin-bottom: 1.25rem; }
        table {
            width: 100%;
            border-collapse: collapse;
            font-size: 0.95rem;
            overflow-x: auto;
            display: block;
        }
        th, td {
            padding: 0.75rem 1rem;
            text-align: left;
            border-bottom: 1px solid var(--border);
            white-space: nowrap;
        }
        th { background: #182234; color: var(--text-muted); font-weight: 600; }
        tr:hover td { background: var(--surface-hover); }
        .num { text-align: right; }
        .bar-container {
            width: 120px;
            height: 10px;
            background: #334155;
            border-radius: 5px;
            overflow: hidden;
            display: inline-block;
            vertical-align: middle;
            margin-right: 8px;
        }
        .bar-fill { height: 100%; border-radius: 5px; }
        .fill-good { background: var(--success); }
        .fill-warn { background: var(--warning); }
        .fill-danger { background: var(--danger); }
        .badge {
            display: inline-block;
            padding: 0.2rem 0.6rem;
            border-radius: 0.375rem;
            font-size: 0.8rem;
            font-weight: 600;
            background: #0f172a;
            color: var(--accent);
            border: 1px solid var(--border);
        }
        footer {
            text-align: center;
            color: var(--text-muted);
            font-size: 0.875rem;
            margin-top: 3rem;
            padding-top: 1.5rem;
            border-top: 1px solid var(--border);
        }
    "#);
    html.push_str("</style>\n</head>\n<body>\n");
    html.push_str("<div class=\"container\">\n");

    // Header
    html.push_str("<header>\n");
    html.push_str("  <h1>Cassandra Exploratory Data Analysis</h1>\n");
    html.push_str(
        "  <div class=\"subtitle\">Automated Statistical Report & Data Intelligence</div>\n",
    );
    html.push_str("</header>\n");

    // Summary Cards
    html.push_str("<div class=\"grid-cards\">\n");
    html.push_str(&format!(
        "  <div class=\"card\"><span class=\"card-label\">Total Rows</span><span class=\"card-val\">{}</span></div>\n",
        rows
    ));
    html.push_str(&format!(
        "  <div class=\"card\"><span class=\"card-label\">Total Columns</span><span class=\"card-val\">{}</span></div>\n",
        cols
    ));
    html.push_str(&format!(
        "  <div class=\"card\"><span class=\"card-label\">Duplicate Rows</span><span class=\"card-val\">{}</span></div>\n",
        duplicate_rows
    ));
    html.push_str(&format!(
        "  <div class=\"card\"><span class=\"card-label\">Missing Cells</span><span class=\"card-val\">{:.2}%</span></div>\n",
        missing_cell_pct
    ));
    html.push_str("</div>\n");

    // Dataset Columns Overview
    html.push_str("<div class=\"section\">\n");
    html.push_str("  <h2>Column Overview & Completeness</h2>\n");
    html.push_str("  <table>\n");
    html.push_str("    <thead><tr><th>Column</th><th>Dtype</th><th class=\"num\">Missing Count</th><th class=\"num\">Missing (%)</th><th>Completeness</th></tr></thead>\n");
    html.push_str("    <tbody>\n");
    for (name, dtype, null_cnt, missing_pct) in &col_overviews {
        let completeness = 100.0 - missing_pct;
        let fill_class = if completeness > 90.0 {
            "fill-good"
        } else if completeness > 60.0 {
            "fill-warn"
        } else {
            "fill-danger"
        };
        html.push_str(&format!(
            "    <tr><td><strong>{}</strong></td><td><span class=\"badge\">{}</span></td><td class=\"num\">{}</td><td class=\"num\">{:.2}%</td><td><div class=\"bar-container\"><div class=\"bar-fill {}\" style=\"width: {:.1}%\"></div></div>{:.1}%</td></tr>\n",
            escape(name), escape(dtype), null_cnt, missing_pct, fill_class, completeness, completeness
        ));
    }
    html.push_str("    </tbody>\n  </table>\n</div>\n");

    // Numerical Statistics Table
    if !num_stats.is_empty() {
        html.push_str("<div class=\"section\">\n");
        html.push_str("  <h2>Numerical Features Descriptive Statistics</h2>\n");
        html.push_str("  <table>\n");
        html.push_str("    <thead><tr><th>Feature</th><th class=\"num\">Count</th><th class=\"num\">Mean</th><th class=\"num\">Std Dev</th><th class=\"num\">Min</th><th class=\"num\">25%</th><th class=\"num\">Median</th><th class=\"num\">75%</th><th class=\"num\">Max</th><th class=\"num\">Skewness</th><th class=\"num\">Kurtosis</th></tr></thead>\n");
        html.push_str("    <tbody>\n");
        for s in &num_stats {
            html.push_str(&format!(
                "    <tr><td><strong>{}</strong></td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>\n",
                escape(&s.name), s.count, format_metric(s.mean,3), format_metric(s.std,3), format_metric(s.min,3), format_metric(s.q25,3), format_metric(s.median,3), format_metric(s.q75,3), format_metric(s.max,3), format_metric(s.skewness,3), format_metric(s.kurtosis,3)
            ));
        }
        html.push_str("    </tbody>\n  </table>\n</div>\n");
    }

    // Categorical Statistics Table
    if !cat_stats.is_empty() {
        html.push_str("<div class=\"section\">\n");
        html.push_str("  <h2>Categorical Features Summary</h2>\n");
        html.push_str("  <table>\n");
        html.push_str("    <thead><tr><th>Feature</th><th class=\"num\">Count</th><th class=\"num\">Unique Values</th><th>Top Value</th><th class=\"num\">Top Frequency</th><th class=\"num\">Top (%)</th></tr></thead>\n");
        html.push_str("    <tbody>\n");
        for s in &cat_stats {
            let top_pct = if s.count > 0 {
                (s.freq as f64 / s.count as f64) * 100.0
            } else {
                0.0
            };
            html.push_str(&format!(
                "    <tr><td><strong>{}</strong></td><td class=\"num\">{}</td><td class=\"num\">{}</td><td><code>{}</code></td><td class=\"num\">{}</td><td class=\"num\">{:.2}%</td></tr>\n",
                escape(&s.name), s.count, s.unique, escape(&s.top), s.freq, top_pct
            ));
        }
        html.push_str("    </tbody>\n  </table>\n</div>\n");
    }

    // Correlation Matrix Table
    if let Some(correlation) = &correlation_data {
        let corr_names = &correlation.columns;
        let matrix = &correlation.values;
        html.push_str("<div class=\"section\">\n");
        html.push_str("  <h2>Pearson Correlation Matrix</h2>\n");
        html.push_str("  <table>\n");
        html.push_str("    <thead><tr><th>Feature</th>");
        for name in corr_names {
            html.push_str(&format!("<th class=\"num\">{}</th>", escape(name)));
        }
        html.push_str("</tr></thead>\n    <tbody>\n");

        for (i, row_name) in corr_names.iter().enumerate() {
            html.push_str(&format!(
                "    <tr><td><strong>{}</strong></td>",
                escape(row_name)
            ));
            for (j, val) in matrix[i].iter().enumerate() {
                let color_style = if *val >= 0.0 {
                    let alpha = (val.abs() * 0.7).clamp(0.05, 0.85);
                    format!("background: rgba(56, 189, 248, {:.2}); color: #fff;", alpha)
                } else {
                    let alpha = (val.abs() * 0.7).clamp(0.05, 0.85);
                    format!(
                        "background: rgba(248, 113, 113, {:.2}); color: #fff;",
                        alpha
                    )
                };
                html.push_str(&format!(
                    "<td class=\"num\" style=\"{}\">{}</td>",
                    color_style,
                    if correlation.defined[i][j] {
                        format_metric(*val, 2)
                    } else {
                        "N/A".into()
                    }
                ));
            }
            html.push_str("</tr>\n");
        }
        html.push_str("    </tbody>\n  </table>\n</div>\n");
    }

    // Footer
    html.push_str("<footer>Generated by Cassandra (Rust EDAS)</footer>\n");
    html.push_str("</div>\n</body>\n</html>");

    let mut out_file = File::create(output_file).map_err(|e| {
        anyhow!(
            "Failed to create report file at {}: {}",
            output_file.display(),
            e
        )
    })?;
    out_file
        .write_all(html.as_bytes())
        .map_err(|e| anyhow!("Failed to write HTML report content: {}", e))?;

    info!("Automated EDA report saved to {}", output_file.display());
    Ok(())
}
