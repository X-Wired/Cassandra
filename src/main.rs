use cassandra::{core, eda, engine, tests};

use anyhow::Result;
use cassandra::{
    app::{
        CassandraApp,
        v2::{WorkflowRequestV2, WorkflowV2},
    },
    execution::{ExecutionMode, ExecutionOptions},
};
use clap::{Parser, Subcommand};
use log::{error, info};
use std::fs;
use std::path::{Path, PathBuf};

#[global_allocator]
static ALLOCATOR: cassandra::execution::StreamingAllocator =
    cassandra::execution::StreamingAllocator;

const BANNER: &str = concat!(
    r#"
  /$$$$$$                                                         /$$                   
 /$$__  $$                                                       | $$                   
| $$  \__/  /$$$$$$   /$$$$$$$ /$$$$$$$  /$$$$$$  /$$$$$$$   /$$$$$$$  /$$$$$$  /$$$$$$ 
| $$       |____  $$ /$$_____//$$_____/ |____  $$| $$__  $$ /$$__  $$ /$$__  $$|____  $$
| $$        /$$$$$$$|  $$$$$$|  $$$$$$   /$$$$$$$| $$  \ $$| $$  | $$| $$  \__/ /$$$$$$$
| $$    $$ /$$__  $$ \____  $$\____  $$ /$$__  $$| $$  | $$| $$  | $$| $$      /$$__  $$
|  $$$$$$/|  $$$$$$$ /$$$$$$$//$$$$$$$/|  $$$$$$$| $$  | $$|  $$$$$$$| $$     |  $$$$$$$
 \______/  \_______/|_______/|_______/  \_______/|__/  |__/ \_______/|__/      \_______/ "#,
    env!("CARGO_PKG_VERSION"),
    "\nDefinitive Exploratory Data Analysis & Data Engineering Platform (Rust Edition)\n",
);

#[derive(Parser, Debug)]
#[command(
    name = "cassandra",
    about = "Unified Data Platform: EDA & Data Engineering Engine",
    version,
    subcommand_precedence_over_arg = true
)]
pub struct Args {
    #[command(subcommand)]
    pub command: Option<Commands>,
    /// Complete-file execution policy; auto selects blocks above 1 GB.
    #[arg(long, global=true, value_parser=["auto","in_memory","chunked"])]
    pub execution_mode: Option<String>,
    /// Select an Excel sheet (explicit source options use strict parsing).
    #[arg(long, global = true)]
    pub sheet: Option<String>,
    /// CSV/TSV separator, exactly one byte.
    #[arg(long, global = true)]
    pub separator: Option<String>,
    #[arg(long, global=true, value_parser=["strict","tolerant"])]
    pub parse_errors: Option<String>,
    /// Rows per processing batch; never a first-N limit.
    #[arg(long, global = true)]
    pub batch_rows: Option<usize>,
    /// Parent directory for owned temporary execution files.
    #[arg(long, global = true)]
    pub temp_dir: Option<PathBuf>,
    /// Save the versioned execution report as JSON.
    #[arg(long, global = true)]
    pub run_json: Option<PathBuf>,
    /// Inspect execution requirements without running the workflow.
    #[arg(long, global = true)]
    pub inspect_execution: bool,

    /// Path to the dataset file (CSV, Parquet, Arrow, Excel, JSON, etc.)
    #[arg(value_name = "FILEPATH")]
    pub filepath: Option<PathBuf>,

    /// Output file path for the automated EDA report (HTML)
    #[arg(long, value_name = "FILE")]
    pub run_report: Option<PathBuf>,

    /// Read only the first N rows (legacy limit, not a processing batch size).
    #[arg(long, value_name = "N")]
    pub chunksize: Option<usize>,

    /// Directory to save plots instead of skipping image files
    #[arg(long, value_name = "DIR")]
    pub save_plots: Option<PathBuf>,

    /// Run dataset overview analysis
    #[arg(long)]
    pub run_overview: bool,

    /// Run descriptive statistics and duplicate analysis
    #[arg(long)]
    pub run_stats: bool,

    /// Run correlation and additional visualizations
    #[arg(long)]
    pub run_plots: bool,

    /// Run unit tests and exit
    #[arg(long)]
    pub run_tests: bool,
}

#[derive(Subcommand, Debug)]
pub enum Commands {
    /// Compare exact aggregates and reproducible sample distributions.
    Compare {
        left: PathBuf,
        right: PathBuf,
        #[arg(long)]
        output: Option<PathBuf>,
    },
    /// Dedicated Exploratory Data Analysis
    Eda {
        /// Dataset filepath
        filepath: PathBuf,
        /// Generate static HTML report
        #[arg(long, value_name = "FILE")]
        report: Option<PathBuf>,
        /// Generate a self-contained interactive HTML dashboard
        #[arg(long, value_name = "FILE")]
        interactive_report: Option<PathBuf>,
        /// Directory to save plots
        #[arg(long, value_name = "DIR")]
        save_plots: Option<PathBuf>,
        /// Read only the first N rows (legacy limit).
        #[arg(long)]
        chunksize: Option<usize>,
    },
    /// SQL querying against datasets with the selected execution policy
    Query {
        /// SQL query to execute
        query: String,
        /// Optional dataset file to preload as 'data'
        #[arg(short, long)]
        file: Option<PathBuf>,
        /// Register an additional file as a SQL table (repeatable, NAME=FILE)
        #[arg(long = "table", value_name = "NAME=FILE")]
        tables: Vec<String>,
        /// Output file path (.csv, .parquet)
        #[arg(short, long)]
        output: Option<PathBuf>,
    },
    /// Data quality & contract testing
    Validate {
        /// Dataset filepath
        filepath: PathBuf,
        /// Contract rules file (JSON/YAML)
        #[arg(short, long, required = true)]
        rules: PathBuf,
        /// Fail with non-zero exit code if contracts are violated
        #[arg(long)]
        strict: bool,
    },
    /// Declarative ETL pipeline execution
    Pipeline {
        /// Path to pipeline configuration
        config: PathBuf,
    },
    /// High-speed format transcoding & conversion
    Convert {
        /// Input dataset file or directory
        input: PathBuf,
        /// Output dataset file or directory
        output: PathBuf,
        /// Target format (parquet, ipc, csv)
        #[arg(long, default_value = "parquet")]
        to: String,
        /// Parquet compression: snappy, zstd, or uncompressed
        #[arg(long, default_value = "snappy")]
        compression: String,
        /// Hive-style partition columns (Parquet only)
        #[arg(long = "partition-by", value_delimiter = ',')]
        partition_by: Vec<String>,
    },
}

fn main() -> Result<()> {
    // SAFETY: first action in main, before any engine or application threads.
    unsafe {
        cassandra::execution::initialize_runtime_before_threads()?;
    }
    // Print banner matching Cassandra identity
    println!("{}", BANNER);

    // Initialize logger with clean output format
    env_logger::Builder::from_default_env()
        .filter_level(log::LevelFilter::Info)
        .format_target(false)
        .format_timestamp(None)
        .init();

    let args = Args::parse();
    let mut options = ExecutionOptions {
        mode: match args.execution_mode.as_deref() {
            Some("chunked") => ExecutionMode::Chunked,
            Some("in_memory") => ExecutionMode::InMemory,
            _ => ExecutionMode::Auto,
        },
        batch_rows: args
            .batch_rows
            .unwrap_or(cassandra::execution::DEFAULT_BATCH_ROWS),
        temp_dir: args.temp_dir.clone(),
        row_limit: None,
        source_options: Default::default(),
        source_snapshots: Default::default(),
        include_examples: false,
        contracts: Default::default(),
    };
    if args.sheet.is_some() || args.separator.is_some() || args.parse_errors.is_some() {
        options.source_options.insert(
            PathBuf::from("*"),
            cassandra::core::source_options::SourceReadOptions {
                sheet: args.sheet.clone(),
                separator: args.separator.clone(),
                parse_errors: if args.parse_errors.as_deref() == Some("tolerant") {
                    cassandra::core::source_options::ParseErrors::Tolerant
                } else {
                    Default::default()
                },
            },
        );
    }
    options.validate()?;
    let force_v2 = !options.source_options.is_empty()
        || args.execution_mode.is_some()
        || args.batch_rows.is_some()
        || args.temp_dir.is_some()
        || args.run_json.is_some()
        || args.inspect_execution;

    // Check if subcommand was requested
    if let Some(cmd) = args.command {
        match cmd {
            Commands::Compare {
                left,
                right,
                output,
            } => {
                use cassandra::app::comparison::{ComparisonInput, ComparisonRequest};
                let read_options = options
                    .source_options
                    .get(Path::new("*"))
                    .cloned()
                    .unwrap_or_default();
                if args.inspect_execution {
                    let app = CassandraApp::default();
                    let left = app.inspect_workflow(&WorkflowRequestV2 {
                        options: options.clone(),
                        workflow: WorkflowV2::OpenDataset { path: left },
                    })?;
                    let right = app.inspect_workflow(&WorkflowRequestV2 {
                        options,
                        workflow: WorkflowV2::OpenDataset { path: right },
                    })?;
                    println!(
                        "{}",
                        serde_json::to_string_pretty(
                            &serde_json::json!({"left":left,"right":right,"comparison":"hybrid"})
                        )?
                    );
                    return Ok(());
                }
                let report = CassandraApp::default().compare_datasets(
                    ComparisonRequest {
                        left: ComparisonInput::Source {
                            path: left,
                            read_options: read_options.clone(),
                        },
                        right: ComparisonInput::Source {
                            path: right,
                            read_options,
                        },
                        options,
                    },
                    Default::default(),
                )?;
                if let Some(path) = output.as_ref().or(args.run_json.as_ref()) {
                    let ctx = cassandra::execution::ExecutionContext::new(
                        Default::default(),
                        Default::default(),
                    )?;
                    let publication = cassandra::execution::storage::Publication::new(path)?;
                    fs::write(&publication.staging, serde_json::to_vec_pretty(&report)?)?;
                    publication.publish(&ctx)?;
                }
                println!("{}", serde_json::to_string_pretty(&report)?);
                return Ok(());
            }
            Commands::Eda {
                filepath,
                report,
                interactive_report,
                save_plots,
                chunksize,
            } => {
                let mut eda_options = options.clone();
                eda_options.row_limit = chunksize;
                if run_v2_if_needed(
                    WorkflowV2::Eda {
                        path: filepath.clone(),
                        report_path: report.clone(),
                        interactive_report_path: interactive_report.clone(),
                        plots_directory: save_plots.clone(),
                    },
                    eda_options,
                    force_v2,
                    args.inspect_execution,
                    args.run_json.as_deref(),
                )? {
                    return Ok(());
                }
                let save_plots_dir = if let Some(ref dir) = save_plots {
                    fs::create_dir_all(dir)?;
                    info!("Plots will be saved to: {}", dir.display());
                    Some(dir.as_path())
                } else {
                    None
                };

                let df = match core::loader::load_data(&filepath, chunksize) {
                    Ok(data) => data,
                    Err(e) => {
                        error!("{}", e);
                        std::process::exit(1);
                    }
                };

                eda::overview::overview(&df);
                eda::stats::descriptive_stats(&df);
                eda::stats::duplicate_and_value_counts(&df);
                eda::plots::correlation_and_heatmap(&df, save_plots_dir)?;
                eda::plots::additional_visualizations(&df, save_plots_dir)?;

                if let Some(report_file) = &report {
                    eda::report::generate_automated_report(&df, report_file)?;
                }
                if let Some(interactive_file) = &interactive_report {
                    eda::interactive::generate_interactive_report(&df, interactive_file)?;
                }
            }
            Commands::Query {
                query,
                file,
                tables,
                output,
            } => {
                let mut inputs = Vec::new();
                if let Some(f) = file {
                    inputs.push(cassandra::app::SqlTableInput {
                        name: "data".to_owned(),
                        path: f,
                        read_options: None,
                    });
                }
                for table in tables {
                    let (name, path) = table.split_once('=').ok_or_else(|| {
                        anyhow::anyhow!("Invalid --table '{}': expected NAME=FILE", table)
                    })?;
                    if name.is_empty() || path.is_empty() {
                        anyhow::bail!(
                            "Invalid --table '{}': both NAME and FILE are required",
                            table
                        );
                    }
                    inputs.push(cassandra::app::SqlTableInput {
                        name: name.to_owned(),
                        path: PathBuf::from(path),
                        read_options: None,
                    });
                }
                let app = cassandra::app::CassandraApp::default();
                if run_v2_if_needed(
                    WorkflowV2::Query {
                        request: cassandra::app::QueryRequest {
                            query: query.clone(),
                            tables: inputs.clone(),
                            output_path: output.clone(),
                        },
                    },
                    options.clone(),
                    force_v2,
                    args.inspect_execution,
                    args.run_json.as_deref(),
                )? {
                    return Ok(());
                }
                let df = app.execute_query_frame(&cassandra::app::QueryRequest {
                    query,
                    tables: inputs,
                    output_path: output.clone(),
                })?;
                if let Some(out) = output {
                    info!("Query results saved to {}", out.display());
                } else {
                    println!("\nQuery Results:\n{}", engine::sql::format_table(&df)?);
                }
            }
            Commands::Validate {
                filepath,
                rules,
                strict,
            } => {
                if run_v2_if_needed(
                    WorkflowV2::Validation {
                        dataset_path: filepath.clone(),
                        rules_path: rules.clone(),
                        strict,
                    },
                    options.clone(),
                    force_v2,
                    args.inspect_execution,
                    args.run_json.as_deref(),
                )? {
                    return Ok(());
                }
                let result =
                    cassandra::app::CassandraApp::default().validate(&filepath, &rules, strict)?;
                println!("{}", serde_json::to_string_pretty(&result.report)?);
                if result.failed {
                    std::process::exit(1);
                }
            }
            Commands::Pipeline { config } => {
                let loaded = CassandraApp::default().load_pipeline(&config)?;
                let quality_enabled = loaded.quality.is_some();
                if run_v2_if_needed(
                    WorkflowV2::Pipeline { config: loaded },
                    options.clone(),
                    force_v2 || quality_enabled,
                    args.inspect_execution,
                    args.run_json.as_deref(),
                )? {
                    return Ok(());
                }
                info!("Executing pipeline: {}", config.display());
                let summary = cassandra::app::CassandraApp::default().run_pipeline(&config)?;
                println!(
                    "Pipeline completed successfully with shape ({}, {})",
                    summary.row_count, summary.column_count
                );
            }
            Commands::Convert {
                input,
                output,
                to,
                compression,
                partition_by,
            } => {
                if run_v2_if_needed(
                    WorkflowV2::Conversion {
                        request: cassandra::app::ConvertRequest {
                            input: input.clone(),
                            output: output.clone(),
                            target: to.clone(),
                            compression: compression.clone(),
                            partition_by: partition_by.clone(),
                        },
                    },
                    options.clone(),
                    force_v2,
                    args.inspect_execution,
                    args.run_json.as_deref(),
                )? {
                    return Ok(());
                }
                info!(
                    "Converting {} -> {} (format: {})",
                    input.display(),
                    output.display(),
                    to
                );
                cassandra::app::CassandraApp::default().convert(
                    &cassandra::app::ConvertRequest {
                        input,
                        output,
                        target: to,
                        compression,
                        partition_by,
                    },
                )?;
                info!("Conversion complete.");
            }
        }
        return Ok(());
    }

    // Run tests if requested via legacy flag
    if args.run_tests {
        tests::run_tests()?;
        return Ok(());
    }

    // Legacy fallback mode
    let filepath = match &args.filepath {
        Some(p) => p,
        None => {
            eprintln!("Error: Dataset filepath is required when not running --run-tests.");
            eprintln!("Usage: cassandra <FILEPATH> [OPTIONS] or cassandra <COMMAND>");
            std::process::exit(1);
        }
    };

    let save_plots_dir = if let Some(ref dir) = args.save_plots {
        fs::create_dir_all(dir)?;
        info!("Plots will be saved to: {}", dir.display());
        Some(dir.as_path())
    } else {
        None
    };

    let mut legacy_options = options;
    legacy_options.row_limit = args.chunksize;
    if run_v2_if_needed(
        WorkflowV2::Eda {
            path: filepath.clone(),
            report_path: args.run_report.clone(),
            interactive_report_path: None,
            plots_directory: args.save_plots.clone(),
        },
        legacy_options,
        force_v2,
        args.inspect_execution,
        args.run_json.as_deref(),
    )? {
        return Ok(());
    }

    run_legacy_eda(
        filepath,
        args.chunksize,
        save_plots_dir,
        args.run_overview,
        args.run_stats,
        args.run_plots,
        args.run_report.as_deref(),
    )?;

    Ok(())
}

fn run_v2_if_needed(
    workflow: WorkflowV2,
    options: ExecutionOptions,
    force: bool,
    inspect: bool,
    report_path: Option<&Path>,
) -> Result<bool> {
    let app = CassandraApp::default();
    let request = WorkflowRequestV2 { options, workflow };
    let plan = app.inspect_workflow(&request)?;
    if !force && plan.resolved_mode == ExecutionMode::InMemory {
        return Ok(false);
    }
    if inspect {
        println!("{}", serde_json::to_string_pretty(&plan)?);
        return Ok(true);
    }
    let response = app.run_workflow_v2(
        request,
        std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false)),
    )?;
    if let Some(path) = report_path {
        let ctx = cassandra::execution::ExecutionContext::new(
            ExecutionOptions::default(),
            Default::default(),
        )?;
        let publication = cassandra::execution::storage::Publication::new(path)?;
        fs::write(
            &publication.staging,
            serde_json::to_vec_pretty(&response.run)?,
        )?;
        publication.publish(&ctx)?;
    }
    println!("{}", serde_json::to_string_pretty(&response)?);
    if response.failed {
        anyhow::bail!(
            "{}",
            response
                .run
                .error
                .as_ref()
                .map(|e| e.message.as_str())
                .unwrap_or("Workflow failed contract checks")
        );
    }
    Ok(true)
}

#[cfg(test)]
fn validation_should_fail(strict: bool, all_passed: bool) -> bool {
    strict && !all_passed
}

#[cfg(test)]
mod upgrade_cli_tests {
    use super::*;

    #[test]
    fn directory_conversion_is_recursive_and_preserves_paths() -> Result<()> {
        let root = std::env::temp_dir().join(format!("cassandra_convert_{}", std::process::id()));
        let input = root.join("input");
        let output = root.join("output");
        fs::create_dir_all(input.join("nested"))?;
        fs::write(input.join("root.csv"), "id,value\n1,one\n")?;
        fs::write(input.join("nested/child.csv"), "id,value\n2,two\n")?;
        cassandra::app::CassandraApp::default().convert(&cassandra::app::ConvertRequest {
            input: input.clone(),
            output: output.clone(),
            target: "parquet".to_owned(),
            compression: "zstd".to_owned(),
            partition_by: Vec::new(),
        })?;
        assert!(output.join("root.parquet").is_file());
        assert!(output.join("nested/child.parquet").is_file());
        let converted = core::loader::load_data(&output.join("nested/child.parquet"), None)?;
        assert_eq!(converted.height(), 1);
        let _ = fs::remove_dir_all(root);
        Ok(())
    }

    #[test]
    fn partitioned_single_file_conversion_writes_hive_directories() -> Result<()> {
        let root = std::env::temp_dir().join(format!(
            "cassandra_partition_convert_{}",
            std::process::id()
        ));
        fs::create_dir_all(&root)?;
        let source = root.join("data.csv");
        fs::write(&source, "region,value\nwest,1\neast,2\nwest,3\n")?;
        let output = root.join("lake");
        cassandra::app::CassandraApp::default().convert(&cassandra::app::ConvertRequest {
            input: source.clone(),
            output: output.clone(),
            target: "parquet".to_owned(),
            compression: "snappy".to_owned(),
            partition_by: vec!["region".to_owned()],
        })?;
        let entries = fs::read_dir(&output)?
            .map(|entry| entry.map(|e| e.file_name()))
            .collect::<std::io::Result<Vec<_>>>()?;
        assert!(
            output.join("region=west").is_dir(),
            "partition entries: {entries:?}"
        );
        assert!(
            output.join("region=east").is_dir(),
            "partition entries: {entries:?}"
        );
        let _ = fs::remove_dir_all(root);
        Ok(())
    }

    #[test]
    fn validation_exit_is_strict_only() {
        assert!(!validation_should_fail(false, false));
        assert!(!validation_should_fail(true, true));
        assert!(validation_should_fail(true, false));
    }
}

fn run_legacy_eda(
    filepath: &Path,
    chunksize: Option<usize>,
    save_plots: Option<&Path>,
    run_overview: bool,
    run_stats: bool,
    run_plots: bool,
    run_report: Option<&Path>,
) -> Result<()> {
    let df = match core::loader::load_data(filepath, chunksize) {
        Ok(data) => data,
        Err(e) => {
            error!("{}", e);
            std::process::exit(1);
        }
    };

    let selective = run_overview || run_stats || run_plots;
    if selective {
        if run_overview {
            eda::overview::overview(&df);
        }
        if run_stats {
            eda::stats::descriptive_stats(&df);
            eda::stats::duplicate_and_value_counts(&df);
        }
        if run_plots {
            eda::plots::correlation_and_heatmap(&df, save_plots)?;
            eda::plots::additional_visualizations(&df, save_plots)?;
        }
    } else {
        // Default: run all analyses
        eda::overview::overview(&df);
        eda::stats::descriptive_stats(&df);
        eda::stats::duplicate_and_value_counts(&df);
        eda::plots::correlation_and_heatmap(&df, save_plots)?;
        eda::plots::additional_visualizations(&df, save_plots)?;
    }

    if let Some(report_file) = run_report {
        eda::report::generate_automated_report(&df, report_file)?;
    }

    Ok(())
}
