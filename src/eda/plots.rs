use anyhow::{Result, anyhow};
use log::info;
use plotters::prelude::*;
use polars::prelude::*;
use std::path::Path;

use super::stats::{
    compute_correlation_details, compute_numeric_stats, extract_numeric_values, format_metric,
    is_numeric_dtype,
};

/// Print correlation matrix and optionally render heatmap PNG
pub fn correlation_and_heatmap(df: &DataFrame, save_plots: Option<&Path>) -> Result<()> {
    if let Some(correlation) = compute_correlation_details(df) {
        let names = &correlation.columns;
        let mut matrix = correlation.values.clone();
        for (i, row) in matrix.iter_mut().enumerate() {
            for (j, value) in row.iter_mut().enumerate() {
                if !correlation.defined[i][j] {
                    *value = f64::NAN;
                }
            }
        }
        println!("\nCorrelation Matrix:");
        print!("{:<15}", "");
        for name in names {
            let label = if name.len() > 10 {
                &name[..10]
            } else {
                name.as_str()
            };
            print!("{:>12}", label);
        }
        println!();
        println!("{}", "-".repeat(15 + 12 * names.len()));

        for (i, row_name) in names.iter().enumerate() {
            let label = if row_name.len() > 14 {
                &row_name[..14]
            } else {
                row_name.as_str()
            };
            print!("{:<15}", label);
            for val in &matrix[i] {
                print!("{:>12}", format_metric(*val, 2));
            }
            println!();
        }

        if let Some(dir) = save_plots {
            let plot_path = dir.join("correlation_heatmap.png");
            draw_correlation_heatmap(&names, &matrix, &plot_path)
                .map_err(|e| anyhow!("Failed to draw correlation heatmap: {}", e))?;
            info!("Saved correlation heatmap to {}", plot_path.display());
        }
    } else {
        println!("\nNot enough numerical columns for correlation analysis.");
    }

    Ok(())
}

/// Draw a correlation heatmap with coolwarm-style color mapping and numeric annotations
fn draw_correlation_heatmap(
    names: &[String],
    matrix: &[Vec<f64>],
    output_path: &Path,
) -> Result<()> {
    let n = names.len();
    let cell_size = (600 / n).clamp(40, 100) as u32;
    let margin = 120u32;
    let width = margin * 2 + cell_size * n as u32;
    let height = margin * 2 + cell_size * n as u32;

    let root = BitMapBackend::new(output_path, (width, height)).into_drawing_area();
    root.fill(&WHITE)?;

    let title_style = ("sans-serif", 22).into_font().color(&BLACK);
    root.draw_text(
        "Correlation Matrix Heatmap",
        &title_style,
        ((width / 2) as i32 - 140, 25),
    )?;

    // Draw cells
    for i in 0..n {
        let y0 = margin as i32 + (i as u32 * cell_size) as i32;
        let y1 = y0 + cell_size as i32;

        let label_name = if names[i].len() > 12 {
            format!("{}...", &names[i][..10])
        } else {
            names[i].clone()
        };
        let label_style = ("sans-serif", 13).into_font().color(&BLACK);
        root.draw_text(
            &label_name,
            &label_style,
            (15, y0 + (cell_size as i32 / 2) - 6),
        )?;

        root.draw_text(
            &label_name,
            &label_style,
            (
                margin as i32 + (i as u32 * cell_size) as i32 + 5,
                (margin as i32) - 25,
            ),
        )?;

        for j in 0..n {
            let x0 = margin as i32 + (j as u32 * cell_size) as i32;
            let x1 = x0 + cell_size as i32;
            let val = matrix[i][j];

            let color = if !val.is_finite() {
                RGBColor(220, 220, 220)
            } else if val >= 0.0 {
                let intensity = (val.clamp(0.0, 1.0) * 200.0) as u8;
                RGBColor(255, 255 - intensity, 255 - intensity)
            } else {
                let intensity = ((-val).clamp(0.0, 1.0) * 200.0) as u8;
                RGBColor(255 - intensity, 255 - intensity, 255)
            };

            root.draw(&Rectangle::new([(x0, y0), (x1, y1)], color.filled()))?;
            root.draw(&Rectangle::new([(x0, y0), (x1, y1)], BLACK.stroke_width(1)))?;

            let text = format_metric(val, 2);
            let text_color = if val.abs() > 0.65 { WHITE } else { BLACK };
            let font = ("sans-serif", (cell_size / 3).clamp(11, 16))
                .into_font()
                .color(&text_color);
            root.draw_text(
                &text,
                &font,
                (
                    x0 + (cell_size as i32 / 4) - 2,
                    y0 + (cell_size as i32 / 2) - 6,
                ),
            )?;
        }
    }

    root.present()?;
    Ok(())
}

/// Draw distribution histograms, boxplots, pairplot, and missingness matrix
pub fn additional_visualizations(df: &DataFrame, save_plots: Option<&Path>) -> Result<()> {
    let dir = match save_plots {
        Some(d) => d,
        None => {
            info!("No --save-plots directory specified; skipping plot image files.");
            return Ok(());
        }
    };

    let col_names = df.get_column_names();
    let mut numeric_col_names = Vec::new();

    for name in col_names {
        if let Ok(col) = df.column(name) {
            if is_numeric_dtype(col.dtype()) {
                numeric_col_names.push(name.to_string());

                // 1. Distribution histogram
                let dist_path = dir.join(format!("{}_distribution.png", name));
                if let Err(e) = draw_distribution_plot(col, &dist_path) {
                    log::warn!("Failed to draw distribution for {}: {}", name, e);
                } else {
                    info!(
                        "Saved distribution plot for {} to {}",
                        name,
                        dist_path.display()
                    );
                }

                // 2. Box plot
                let box_path = dir.join(format!("{}_boxplot.png", name));
                if let Err(e) = draw_boxplot(col, &box_path) {
                    log::warn!("Failed to draw boxplot for {}: {}", name, e);
                } else {
                    info!("Saved boxplot for {} to {}", name, box_path.display());
                }
            }
        }
    }

    // 3. Pairplot if dataset has >= 2 numerical columns and < 5000 rows
    if numeric_col_names.len() >= 2 && df.height() < 5000 {
        let pair_path = dir.join("pairplot.png");
        if let Err(e) = draw_pairplot(df, &numeric_col_names, &pair_path) {
            log::warn!("Failed to draw pairplot: {}", e);
        } else {
            info!("Saved pairplot to {}", pair_path.display());
        }
    }

    // 4. Missing values matrix
    let missing_path = dir.join("missing_values_matrix.png");
    if let Err(e) = draw_missing_values_matrix(df, &missing_path) {
        log::warn!("Failed to draw missing values matrix: {}", e);
    } else {
        info!("Saved missing values matrix to {}", missing_path.display());
    }

    Ok(())
}

/// Draw distribution histogram for a numeric column
fn draw_distribution_plot(col: &Column, output_path: &Path) -> Result<()> {
    let vals = extract_numeric_values(col);
    if vals.is_empty() {
        return Ok(());
    }

    let min_val = vals.iter().cloned().fold(f64::INFINITY, f64::min);
    let max_val = vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
    if (max_val - min_val).abs() < 1e-9 {
        return Ok(());
    }

    let num_bins = 25;
    let bin_width = (max_val - min_val) / num_bins as f64;
    let mut bin_counts = vec![0usize; num_bins];

    for &v in &vals {
        let mut idx = ((v - min_val) / bin_width).floor() as usize;
        if idx >= num_bins {
            idx = num_bins - 1;
        }
        bin_counts[idx] += 1;
    }

    let max_count = *bin_counts.iter().max().unwrap_or(&1);

    let root = BitMapBackend::new(output_path, (800, 600)).into_drawing_area();
    root.fill(&WHITE)?;

    let mut chart = ChartBuilder::on(&root)
        .caption(
            format!("Distribution of {}", col.name()),
            ("sans-serif", 22).into_font(),
        )
        .margin(25)
        .x_label_area_size(45)
        .y_label_area_size(55)
        .build_cartesian_2d(min_val..max_val, 0..(max_count as f64 * 1.15) as usize)?;

    chart
        .configure_mesh()
        .x_desc(col.name().as_str())
        .y_desc("Frequency")
        .draw()?;

    for (i, &cnt) in bin_counts.iter().enumerate() {
        let b_start = min_val + i as f64 * bin_width;
        let b_end = b_start + bin_width;
        chart.draw_series(std::iter::once(Rectangle::new(
            [(b_start, 0), (b_end, cnt)],
            RGBColor(70, 130, 180).mix(0.8).filled(),
        )))?;
        chart.draw_series(std::iter::once(Rectangle::new(
            [(b_start, 0), (b_end, cnt)],
            RGBColor(30, 70, 120).stroke_width(1),
        )))?;
    }

    root.present()?;
    Ok(())
}

/// Draw a box plot for outlier and quartile visualization
fn draw_boxplot(col: &Column, output_path: &Path) -> Result<()> {
    let stat = match compute_numeric_stats(col) {
        Some(s) => s,
        None => return Ok(()),
    };

    let vals = extract_numeric_values(col);
    let iqr = stat.q75 - stat.q25;
    let lower_whisker = (stat.q25 - 1.5 * iqr).max(stat.min);
    let upper_whisker = (stat.q75 + 1.5 * iqr).min(stat.max);

    let root = BitMapBackend::new(output_path, (800, 450)).into_drawing_area();
    root.fill(&WHITE)?;

    let padding = (stat.max - stat.min).max(1.0) * 0.1;
    let mut chart = ChartBuilder::on(&root)
        .caption(
            format!("Boxplot for {}", col.name()),
            ("sans-serif", 22).into_font(),
        )
        .margin(25)
        .x_label_area_size(45)
        .y_label_area_size(45)
        .build_cartesian_2d(0.0..10.0, (stat.min - padding)..(stat.max + padding))?;

    chart
        .configure_mesh()
        .y_desc(col.name().as_str())
        .disable_x_mesh()
        .draw()?;

    let cx = 5.0;
    let half_w = 1.5;

    // Whisker lines
    chart.draw_series(std::iter::once(PathElement::new(
        vec![(cx, lower_whisker), (cx, stat.q25)],
        BLACK.stroke_width(2),
    )))?;
    chart.draw_series(std::iter::once(PathElement::new(
        vec![(cx, stat.q75), (cx, upper_whisker)],
        BLACK.stroke_width(2),
    )))?;

    // Whisker caps
    chart.draw_series(std::iter::once(PathElement::new(
        vec![
            (cx - half_w * 0.5, lower_whisker),
            (cx + half_w * 0.5, lower_whisker),
        ],
        BLACK.stroke_width(2),
    )))?;
    chart.draw_series(std::iter::once(PathElement::new(
        vec![
            (cx - half_w * 0.5, upper_whisker),
            (cx + half_w * 0.5, upper_whisker),
        ],
        BLACK.stroke_width(2),
    )))?;

    // Box body (Q1 to Q75)
    chart.draw_series(std::iter::once(Rectangle::new(
        [(cx - half_w, stat.q25), (cx + half_w, stat.q75)],
        RGBColor(144, 190, 109).mix(0.85).filled(),
    )))?;
    chart.draw_series(std::iter::once(Rectangle::new(
        [(cx - half_w, stat.q25), (cx + half_w, stat.q75)],
        BLACK.stroke_width(2),
    )))?;

    // Median line
    chart.draw_series(std::iter::once(PathElement::new(
        vec![(cx - half_w, stat.median), (cx + half_w, stat.median)],
        RED.stroke_width(3),
    )))?;

    // Outlier points
    for &v in &vals {
        if v < lower_whisker || v > upper_whisker {
            chart.draw_series(std::iter::once(Circle::new(
                (cx, v),
                3,
                RGBColor(217, 4, 41).filled(),
            )))?;
        }
    }

    root.present()?;
    Ok(())
}

/// Draw a multi-panel pairplot (scatter plot matrix)
fn draw_pairplot(df: &DataFrame, cols: &[String], output_path: &Path) -> Result<()> {
    let n = cols.len().min(4);
    let selected_cols = &cols[..n];

    let mut col_data = Vec::new();
    for col_name in selected_cols {
        if let Ok(c) = df.column(col_name) {
            col_data.push(extract_numeric_values(c));
        } else {
            col_data.push(Vec::new());
        }
    }

    let size_per_cell = 220u32;
    let total_w = size_per_cell * n as u32 + 80;
    let total_h = size_per_cell * n as u32 + 80;

    let root = BitMapBackend::new(output_path, (total_w, total_h)).into_drawing_area();
    root.fill(&WHITE)?;

    root.draw_text(
        "Pairplot of Numerical Features",
        &("sans-serif", 20).into_font().color(&BLACK),
        ((total_w / 2) as i32 - 130, 15),
    )?;

    let sub_areas = root.margin(40, 40, 40, 40).split_evenly((n, n));

    for (row_idx, _row_name) in selected_cols.iter().enumerate() {
        for (col_idx, _col_name) in selected_cols.iter().enumerate() {
            let area = &sub_areas[row_idx * n + col_idx];
            let x_vals = &col_data[col_idx];
            let y_vals = &col_data[row_idx];

            if x_vals.is_empty() || y_vals.is_empty() {
                continue;
            }

            let x_min = x_vals.iter().cloned().fold(f64::INFINITY, f64::min);
            let x_max = x_vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
            let y_min = y_vals.iter().cloned().fold(f64::INFINITY, f64::min);
            let y_max = y_vals.iter().cloned().fold(f64::NEG_INFINITY, f64::max);

            let x_span = (x_max - x_min).max(1.0);
            let y_span = (y_max - y_min).max(1.0);

            let mut chart = ChartBuilder::on(area).margin(5).build_cartesian_2d(
                (x_min - x_span * 0.05)..(x_max + x_span * 0.05),
                (y_min - y_span * 0.05)..(y_max + y_span * 0.05),
            )?;

            chart.configure_mesh().draw()?;

            let points_to_plot = x_vals.len().min(y_vals.len()).min(1000);
            for i in 0..points_to_plot {
                chart.draw_series(std::iter::once(Circle::new(
                    (x_vals[i], y_vals[i]),
                    2,
                    RGBColor(67, 97, 238).mix(0.6).filled(),
                )))?;
            }
        }
    }

    root.present()?;
    Ok(())
}

/// Draw a missing values matrix similar to missingno.matrix
fn draw_missing_values_matrix(df: &DataFrame, output_path: &Path) -> Result<()> {
    let (rows, cols) = df.shape();
    if rows == 0 || cols == 0 {
        return Ok(());
    }

    let col_names = df.get_column_names();
    let num_cols = col_names.len();
    let sample_rows = rows.min(250);

    let width = 900u32;
    let height = 600u32;

    let root = BitMapBackend::new(output_path, (width, height)).into_drawing_area();
    root.fill(&WHITE)?;

    root.draw_text(
        "Missing Values Matrix",
        &("sans-serif", 22).into_font().color(&BLACK),
        ((width / 2) as i32 - 110, 25),
    )?;

    let margin_left = 60i32;
    let margin_top = 80i32;
    let matrix_w = (width as i32) - margin_left - 60;
    let matrix_h = (height as i32) - margin_top - 80;

    let col_w = matrix_w / num_cols as i32;
    let row_h = (matrix_h as f64 / sample_rows as f64).max(1.0);

    let step = (rows as f64 / sample_rows as f64).max(1.0);

    for (c_idx, name) in col_names.iter().enumerate() {
        let x0 = margin_left + c_idx as i32 * col_w;
        let x1 = x0 + col_w - 2;

        let col_label = if name.len() > 10 {
            format!("{}...", &name[..8])
        } else {
            name.to_string()
        };
        root.draw_text(
            &col_label,
            &("sans-serif", 12).into_font().color(&BLACK),
            (x0, margin_top - 20),
        )?;

        if let Ok(col) = df.column(name) {
            let s = col.as_materialized_series();
            for r_idx in 0..sample_rows {
                let actual_row = ((r_idx as f64) * step) as usize;
                let is_null = if actual_row < s.len() {
                    s.is_null().get(actual_row).unwrap_or(false)
                } else {
                    false
                };

                let y0 = margin_top + (r_idx as f64 * row_h) as i32;
                let y1 = margin_top + ((r_idx + 1) as f64 * row_h) as i32;

                let color = if is_null {
                    RGBColor(230, 230, 230)
                } else {
                    RGBColor(43, 45, 66)
                };

                root.draw(&Rectangle::new([(x0, y0), (x1, y1)], color.filled()))?;
            }
        }
    }

    root.present()?;
    Ok(())
}
