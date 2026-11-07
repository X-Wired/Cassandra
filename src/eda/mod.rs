pub mod interactive;
pub mod overview;
pub mod plots;
pub mod report;
pub mod stats;

pub use interactive::generate_interactive_report;
pub use overview::overview;
pub use plots::{additional_visualizations, correlation_and_heatmap};
pub use report::generate_automated_report;
pub use stats::{
    CategoricalColumnStats, NumericColumnStats, compute_categorical_stats,
    compute_correlation_matrix, compute_numeric_stats, descriptive_stats,
    duplicate_and_value_counts, extract_numeric_values, is_numeric_dtype, percentile,
};

pub(crate) mod html;
