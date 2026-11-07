use log::info;
use polars::prelude::*;

/// Display comprehensive dataset overview information (shape, columns, head/tail, dtypes, nulls)
pub fn overview(df: &DataFrame) {
    info!("Displaying basic dataset information...");
    let (rows, cols) = df.shape();
    println!("Dataset Shape: ({}, {})", rows, cols);

    let col_names: Vec<String> = df
        .get_column_names()
        .iter()
        .map(|s| s.to_string())
        .collect();
    println!("\nColumns: {:?}", col_names);

    println!("\nFirst 5 rows:\n{}", df.head(Some(5)));
    println!("\nLast 5 rows:\n{}", df.tail(Some(5)));

    println!("\nData Info:");
    println!(
        "{:<25} {:<15} {:<15} {:<10}",
        "Column", "Dtype", "Non-Null Count", "Null Count"
    );
    println!("{}", "-".repeat(68));
    for name in &col_names {
        if let Ok(col) = df.column(name) {
            let null_cnt = col.null_count();
            let non_null_cnt = rows.saturating_sub(null_cnt);
            let dtype = format!("{:?}", col.dtype());
            println!(
                "{:<25} {:<15} {:<15} {:<10}",
                name, dtype, non_null_cnt, null_cnt
            );
        }
    }

    println!("\nMissing Values per Column (%):");
    println!("{:<25} {:<15}", "Column", "Missing (%)");
    println!("{}", "-".repeat(42));
    for name in &col_names {
        if let Ok(col) = df.column(name) {
            let null_cnt = col.null_count();
            let pct = if rows > 0 {
                (null_cnt as f64 / rows as f64) * 100.0
            } else {
                0.0
            };
            println!("{:<25} {:<15.2}%", name, pct);
        }
    }
}
