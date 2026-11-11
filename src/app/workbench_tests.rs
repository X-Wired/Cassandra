use super::*;
use crate::{
    app::{
        comparison::{ComparisonInput, ComparisonRequest},
        projects::StorageMode,
        v2::{WorkflowPayloadV2, WorkflowRequestV2, WorkflowV2},
    },
    core::{loader::load_data_with_options, source_options::SourceReadOptions},
    execution::{ExecutionContext, ExecutionMode, ExecutionOptions, source},
};

struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Result<Self> {
        let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("target")
            .join(format!("workbench-{}", crate::execution::unique_id()));
        fs::create_dir_all(&root)?;
        Ok(Self(root))
    }
    fn options(&self) -> ExecutionOptions {
        ExecutionOptions {
            mode: ExecutionMode::Chunked,
            batch_rows: 1,
            temp_dir: Some(self.0.clone()),
            ..Default::default()
        }
    }
}

#[test]
fn every_full_relationship_plot_reads_all_rows_and_reports_missing_sources() -> Result<()> {
    use crate::app::relationships::{RelationshipKind, RelationshipRequest};
    use base64::{Engine, engine::general_purpose::STANDARD};
    let fixture = Fixture::new()?;
    let path = fixture.0.join("relationships.csv");
    let mut csv = String::from("x,y,z,w\n");
    for index in 0..1000 {
        csv.push_str(&format!(
            "{index},{},{},{}\n",
            index % 7,
            index % 3,
            index * 2
        ));
    }
    csv.push_str("1,,3,4\n,2,3,4\n");
    fs::write(&path, csv)?;
    let source = projects::CatalogEntry {
        id: "data".into(),
        alias: "data".into(),
        path,
        read_options: Default::default(),
        fingerprint: None,
        database: None,
    };
    let missing = projects::CatalogEntry {
        id: "missing".into(),
        alias: "missing".into(),
        path: fixture.0.join("missing.csv"),
        ..source.clone()
    };
    let app = CassandraApp::default();
    for (kind, features, count) in [
        (RelationshipKind::Scatter, vec!["x", "y"], 1000),
        (RelationshipKind::Bubble, vec!["x", "y", "z"], 1000),
        (RelationshipKind::Pairplot, vec!["x", "y", "z", "w"], 1002),
        (RelationshipKind::Parallel, vec!["x", "y", "z", "w"], 1002),
        (RelationshipKind::Sequence, vec!["x"], 1001),
    ] {
        let mut options = fixture.options();
        options.row_limit = Some(2);
        options.batch_rows = 17;
        let request = RelationshipRequest {
            sources: vec![source.clone(), missing.clone()],
            kind,
            features: features.into_iter().map(str::to_owned).collect(),
            options,
        };
        let plot = app.plot_relationship(request.clone(), Default::default())?;
        assert_eq!(plot.kind, kind);
        assert_eq!(plot.image.datasets.len(), 1);
        assert_eq!(plot.image.datasets[0].total_rows, 1002);
        assert_eq!(plot.image.datasets[0].plotted_rows, count);
        assert_eq!(plot.image.failures.len(), 1);
        assert_eq!(
            plot.image.coverage,
            crate::app::comparison::PlotCoverage::Full
        );
        assert_eq!(
            &STANDARD.decode(&plot.image.png_base64)?[..8],
            b"\x89PNG\r\n\x1a\n"
        );
        assert!(
            app.plot_relationship(request, Arc::new(std::sync::atomic::AtomicBool::new(true)))
                .is_err()
        );
    }
    assert!(app.disk_frames.lock().unwrap().is_empty());
    Ok(())
}

#[test]
fn query_scroll_metadata_exposes_columns_beyond_the_bounded_preview() -> Result<()> {
    let fixture = Fixture::new()?;
    let path = fixture.0.join("query-wide.csv");
    let names = (0..120)
        .map(|index| format!("c{index}"))
        .collect::<Vec<_>>();
    let values = (0..120).map(|index| index.to_string()).collect::<Vec<_>>();
    fs::write(
        &path,
        format!("{}\n{}\n", names.join(","), values.join(",")),
    )?;
    let app = CassandraApp::default();
    let response = app.run_workflow_v2(
        WorkflowRequestV2 {
            options: fixture.options(),
            workflow: WorkflowV2::Query {
                request: QueryRequest {
                    query: "SELECT * FROM data".into(),
                    tables: vec![SqlTableInput {
                        name: "data".into(),
                        path,
                        read_options: None,
                    }],
                    output_path: None,
                },
            },
        },
        Default::default(),
    )?;
    assert_eq!(response.run.result_schema.len(), 120);
    let Some(WorkflowPayloadV2::Query { preview, .. }) = response.result else {
        bail!("Expected query result")
    };
    assert_eq!(preview.column_names.len(), 100);
    assert_eq!(
        app.selection_preview(&preview.dataset_id, 0, 100, &["c119".into()])?
            .rows,
        vec![vec!["119"]]
    );
    app.close_dataset(&preview.dataset_id)?;
    Ok(())
}

#[test]
fn scatter_is_rendered_in_rust_with_full_and_deterministic_sample_coverage() -> Result<()> {
    use crate::app::{comparison::PlotCoverage, scatter::PlotScatterRequest};
    use base64::{Engine, engine::general_purpose::STANDARD};
    let fixture = Fixture::new()?;
    let path = fixture.0.join("scatter.csv");
    let mut csv = String::from("x,y,label\n");
    for value in 0..1200 {
        csv.push_str(&format!("{value},{},item\n", value * 2));
    }
    csv.push_str("1,,item\n,2,item\nNaN,2,item\n");
    fs::write(&path, csv)?;
    let source = projects::CatalogEntry {
        id: "data".into(),
        alias: "data".into(),
        path: path.clone(),
        read_options: Default::default(),
        fingerprint: None,
        database: None,
    };
    let missing = projects::CatalogEntry {
        id: "missing".into(),
        alias: "missing".into(),
        path: fixture.0.join("missing.csv"),
        ..source.clone()
    };
    let second = projects::CatalogEntry {
        id: "second".into(),
        alias: "second".into(),
        path: fixture.0.join("second.csv"),
        ..source.clone()
    };
    fs::write(&second.path, "x,y\n-1200,2400\n0,0\n")?;
    let mut options = fixture.options();
    options.batch_rows = 37;
    options.row_limit = Some(1);
    let request = PlotScatterRequest {
        sources: vec![source.clone(), second, missing],
        x: "x".into(),
        y: "y".into(),
        coverage: PlotCoverage::Full,
        options,
    };
    let app = CassandraApp::default();
    let full = app.plot_scatter(request.clone(), Default::default())?;
    assert_eq!(full.datasets.len(), 2);
    assert_eq!(full.failures.len(), 1);
    assert_eq!(full.datasets[0].total_rows, 1203);
    assert_eq!(full.datasets[0].paired_rows, 1200);
    assert_eq!(full.datasets[0].plotted_rows, 1200);
    assert_eq!(full.datasets[1].plotted_rows, 2);
    let png = STANDARD.decode(&full.png_base64)?;
    assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
    assert_eq!(u32::from_be_bytes(png[16..20].try_into()?), 960);
    assert_eq!(u32::from_be_bytes(png[20..24].try_into()?), 600);
    if let Some(path) = std::env::var_os("CASSANDRA_SCATTER_PREVIEW") {
        fs::write(path, &png)?;
    }
    let mut sample_request = request.clone();
    sample_request.sources = vec![source.clone()];
    sample_request.coverage = PlotCoverage::Sample;
    let sample = app.plot_scatter(sample_request.clone(), Default::default())?;
    assert_eq!(sample.datasets[0].plotted_rows, 1200);
    assert_eq!(sample.datasets[0].paired_rows, 1200);
    sample_request.options.batch_rows = 4096;
    let repeat = app.plot_scatter(sample_request, Default::default())?;
    assert_eq!(sample.png_base64, repeat.png_base64);
    assert_ne!(sample.png_base64, full.png_base64);
    assert!(app.disk_frames.lock().unwrap().is_empty());
    let mut invalid = request.clone();
    invalid.sources = vec![source];
    invalid.y = "label".into();
    let invalid = app.plot_scatter(invalid, Default::default())?;
    assert!(invalid.datasets.is_empty());
    assert_eq!(invalid.failures.len(), 1);
    assert!(
        app.plot_scatter(request, Arc::new(std::sync::atomic::AtomicBool::new(true)))
            .is_err()
    );
    assert!(fs::read_dir(&fixture.0)?.all(|entry| entry.is_ok_and(|entry| !entry.path().is_dir())));
    Ok(())
}

#[test]
fn exploration_full_uses_all_rows_and_releases_sessions() -> Result<()> {
    use crate::app::comparison::{CatalogExplorationRequest, PlotCoverage, PlotDensityRequest};
    let fixture = Fixture::new()?;
    let path = fixture.0.join("plots.csv");
    let mut csv = String::from("x,y,category\n");
    for value in 0..60_000 {
        csv.push_str(&format!(
            "{value},{},{}\n",
            value * 2,
            if value % 3 == 0 { "b" } else { "a" }
        ));
    }
    fs::write(&path, csv)?;
    let source = projects::CatalogEntry {
        id: "data".into(),
        alias: "data".into(),
        path: path.clone(),
        read_options: Default::default(),
        fingerprint: None,
        database: None,
    };
    let app = CassandraApp::default();
    let mut options = fixture.options();
    options.batch_rows = 4096;
    options.row_limit = Some(10);
    let sample = app.explore_catalog(
        CatalogExplorationRequest {
            sources: vec![source.clone()],
            options: options.clone(),
            coverage: PlotCoverage::Sample,
        },
        Default::default(),
    )?;
    assert_eq!(sample.datasets[0].row_count, 60_000);
    assert_eq!(
        sample.datasets[0].columns[0]
            .histogram
            .as_ref()
            .unwrap()
            .counts
            .iter()
            .sum::<usize>(),
        50_000
    );
    assert_eq!(
        sample.datasets[0].pairplot.as_ref().unwrap().values.len(),
        300
    );
    assert!(app.disk_frames.lock().unwrap().is_empty());
    let full = app.explore_catalog(
        CatalogExplorationRequest {
            sources: vec![source.clone()],
            options: options.clone(),
            coverage: PlotCoverage::Full,
        },
        Default::default(),
    )?;
    assert!(full.failures.is_empty(), "{:?}", full.failures);
    let profile = &full.datasets[0];
    assert_eq!(profile.coverage, PlotCoverage::Full);
    assert_eq!(
        profile.columns[0]
            .histogram
            .as_ref()
            .unwrap()
            .counts
            .iter()
            .sum::<usize>(),
        60_000
    );
    assert_eq!(profile.columns[0].median, Some(29999.5));
    assert_eq!(profile.columns[0].q25, Some(14999.75));
    assert_eq!(profile.columns[0].unique_count, Some(60_000));
    assert_eq!(
        profile.columns[2]
            .value_counts
            .iter()
            .map(|value| value.count)
            .sum::<usize>(),
        60_000
    );
    assert_eq!(profile.columns[2].top_frequency, Some(40_000));
    let correlation = profile.correlation.as_ref().unwrap();
    assert_eq!(correlation.pair_counts[0][1], 60_000);
    assert!((correlation.values[0][1] - 1.).abs() < 1e-10);
    assert!(profile.pairplot.is_none());
    assert!(app.disk_frames.lock().unwrap().is_empty());
    let density = app.full_plot_density(
        PlotDensityRequest {
            sources: vec![source],
            x: "x".into(),
            y: "y".into(),
            options,
        },
        Default::default(),
    )?;
    assert!(density.failures.is_empty());
    assert_eq!(density.grids[0].paired_rows, 60_000);
    assert_eq!(
        density.grids[0].counts.iter().flatten().sum::<u64>(),
        60_000
    );
    Ok(())
}

#[test]
fn exploration_handles_partial_sources_empty_pairs_and_cancellation() -> Result<()> {
    use crate::app::comparison::{CatalogExplorationRequest, PlotCoverage, PlotDensityRequest};
    let fixture = Fixture::new()?;
    let path = fixture.0.join("pairs.csv");
    fs::write(&path, "x,y\n1,2\n2,\n,4\n1,2\n")?;
    let source = projects::CatalogEntry {
        id: "valid".into(),
        alias: "valid".into(),
        path,
        read_options: Default::default(),
        fingerprint: None,
        database: None,
    };
    let missing = projects::CatalogEntry {
        id: "missing".into(),
        alias: "missing".into(),
        path: fixture.0.join("missing.csv"),
        ..source.clone()
    };
    let app = CassandraApp::default();
    let mut options = fixture.options();
    options.batch_rows = 2;
    let report = app.explore_catalog(
        CatalogExplorationRequest {
            sources: vec![source.clone(), missing],
            options: options.clone(),
            coverage: PlotCoverage::Full,
        },
        Default::default(),
    )?;
    assert_eq!(report.datasets.len(), 1);
    assert_eq!(report.failures.len(), 1);
    assert_eq!(report.failures[0].alias, "missing");
    assert_eq!(report.datasets[0].columns[0].null_count, 1);
    assert_eq!(
        report.datasets[0].columns[0]
            .histogram
            .as_ref()
            .unwrap()
            .counts
            .iter()
            .sum::<usize>(),
        3
    );
    assert!(!report.datasets[0].correlation.as_ref().unwrap().defined[0][1]);
    let density = app.full_plot_density(
        PlotDensityRequest {
            sources: vec![source.clone()],
            x: "x".into(),
            y: "y".into(),
            options: options.clone(),
        },
        Default::default(),
    )?;
    assert_eq!(density.grids[0].total_rows, 4);
    assert_eq!(density.grids[0].paired_rows, 2);
    assert_eq!(density.grids[0].counts.iter().flatten().sum::<u64>(), 2);
    let cancelled = Arc::new(std::sync::atomic::AtomicBool::new(true));
    assert!(
        app.explore_catalog(
            CatalogExplorationRequest {
                sources: vec![source],
                options,
                coverage: PlotCoverage::Full
            },
            cancelled
        )
        .is_err()
    );
    assert!(app.disk_frames.lock().unwrap().is_empty());
    Ok(())
}

#[test]
fn exploration_point_samples_are_bounded_for_large_and_wide_frames() -> Result<()> {
    let frame = DataFrame::new(
        5001,
        (0..6)
            .map(|index| {
                Series::new(
                    format!("column_{index}").into(),
                    (0..5001)
                        .map(|row| (row + index) as f64)
                        .collect::<Vec<_>>(),
                )
                .into()
            })
            .collect(),
    )?;
    let profile = summarize_frame("large", "large".into(), &frame, 10)?;
    let pairs = profile.pairplot.unwrap();
    assert_eq!(pairs.values.len(), 300);
    assert_eq!(pairs.columns.len(), 6);
    let wide = DataFrame::new(
        6,
        (0..35)
            .map(|index| {
                Series::new(format!("column_{index}").into(), vec![index as f64; 6]).into()
            })
            .collect(),
    )?;
    let profile = summarize_frame("wide", "wide".into(), &wide, 10)?;
    assert_eq!(profile.pairplot.unwrap().columns.len(), 32);
    Ok(())
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let parent = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target");
        if self.0.parent() == Some(parent.as_path())
            && self
                .0
                .file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("workbench-"))
        {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
}

#[test]
fn project_source_discovery_expands_folders_and_skips_project_artifacts() -> Result<()> {
    let fixture = Fixture::new()?;
    let root = fixture.0.join("project");
    CassandraApp::default().create_project(&root, "Sources".into())?;
    let nested = root.join("inputs");
    let runs = root.join("runs");
    fs::create_dir_all(&nested)?;
    fs::create_dir_all(&runs)?;
    let sales = nested.join("sales.csv");
    let inventory = root.join("inventory.tsv");
    let unsupported = nested.join("notes.txt");
    fs::write(&sales, "id,amount\n1,5\n")?;
    fs::write(&inventory, "id\tstock\n1\t8\n")?;
    fs::write(&unsupported, "Notes about this project")?;
    fs::write(runs.join("result.json"), "{}")?;

    let discovered = projects::discover_project_sources(&root, &[root.clone(), sales.clone()])?;
    assert_eq!(discovered.len(), 2);
    assert!(discovered.iter().any(|source| source.path == sales));
    assert!(discovered.iter().any(|source| source.path == inventory));
    assert!(projects::discover_project_sources(&root, &[unsupported]).is_err());
    assert!(projects::discover_project_sources(&root, &["sales.csv".into()]).is_err());
    Ok(())
}

#[test]
fn explicit_csv_options_match_incremental_and_inspection() -> Result<()> {
    let f = Fixture::new()?;
    let path = f.0.join("source.csv");
    fs::write(&path, "id;name\n1;one\n2;two\n")?;
    let options = SourceReadOptions {
        separator: Some(";".into()),
        ..Default::default()
    };
    let eager = load_data_with_options(&path, None, Some(&options))?;
    let ctx = ExecutionContext::new(f.options(), Default::default())?;
    let chunked = source::prepare_with_options(&path, &ctx, Some(&options))?.collect()?;
    assert!(eager.equals_missing(&chunked));
    assert!(
        SourceReadOptions {
            separator: Some("::".into()),
            ..Default::default()
        }
        .validate()
        .is_err()
    );
    let metadata = CassandraApp::default().inspect_source(&path, options)?;
    assert_eq!(metadata.preview.rows.len(), 2);
    assert_eq!(metadata.columns.len(), 2);
    Ok(())
}

#[test]
fn reports_escape_data_and_mark_undefined_statistics() -> Result<()> {
    let f = Fixture::new()?;
    let df = df!("<em>name</em>"=>["<em>review</em>","<em>review</em>"],"constant"=>[1.,1.],"other"=>[2.,2.])?;
    for interactive in [false, true] {
        let path = f.0.join(format!("{interactive}.html"));
        if interactive {
            crate::eda::interactive::generate_interactive_report(&df, &path)?;
        } else {
            crate::eda::report::generate_automated_report(&df, &path)?;
        }
        let html = fs::read_to_string(&path)?;
        assert!(!html.contains("<em>review</em>"));
        assert!(!html.contains("<em>name</em>"));
        assert!(html.contains("N/A"));
        if !interactive {
            assert!(html.contains("&lt;em&gt;review&lt;/em&gt;"));
        }
    }
    Ok(())
}

#[test]
fn examples_are_global_bounded_and_preserve_null_policy() -> Result<()> {
    let f = Fixture::new()?;
    let path = f.0.join("data.csv");
    fs::write(
        &path,
        format!(
            "id,value\n{}",
            (0..60)
                .map(|i| format!("1,{}\n", if i == 0 { "" } else { "-1" }))
                .collect::<String>()
        ),
    )?;
    let ctx = ExecutionContext::new(f.options(), Default::default())?;
    let contract: Contract = serde_json::from_value(
        serde_json::json!({"rules":[{"type":"unique","column":"id"},{"type":"min_value","column":"value","value":0},{"type":"row_count","max":10}]}),
    )?;
    let report = QualityEngine::verify_lazy_with_examples(
        source::prepare(&path, &ctx)?,
        &contract,
        &ctx,
        true,
    )?;
    assert_eq!(report.results[0].violation_count, 59);
    assert_eq!(report.results[0].examples.len(), 20);
    assert_eq!(report.results[0].examples[0].row_index, 1);
    assert_eq!(report.results[1].violation_count, 59);
    assert_eq!(report.results[1].examples.len(), 20);
    assert_eq!(report.results[1].examples[0].row_index, 1);
    assert!(report.results[2].examples.is_empty());
    Ok(())
}

#[test]
fn project_snapshots_survive_source_changes_and_saved_samples_compare() -> Result<()> {
    let f = Fixture::new()?;
    let input = f.0.join("source.csv");
    fs::write(&input, "x\n1\n2\n3\n4\n")?;
    let root = f.0.join("project");
    let app = CassandraApp::default();
    let mut project = app.create_project(&root, "Test".into())?.project;
    project.options = f.options();
    project.storage_mode = Some(StorageMode::Snapshots);
    app.save_project(&root, &project)?;
    let response = app.run_project_workflow(
        &root,
        WorkflowRequestV2 {
            options: f.options(),
            workflow: WorkflowV2::OpenDataset {
                path: input.clone(),
            },
        },
        StorageMode::References,
        Default::default(),
    )?;
    assert!(!response.failed, "{:?}", response.run.error);
    let id = response.run_id;
    let project = app.open_project(&root)?.project;
    assert_eq!(project.history.len(), 1);
    let copy = &project.history[0].sources[0];
    assert!(copy.snapshot.is_file());
    assert_eq!(copy.sha256.len(), 64);
    fs::write(&input, "x\n100\n200\n")?;
    assert_eq!(fs::read_to_string(&copy.snapshot)?, "x\n1\n2\n3\n4\n");
    if let Some(WorkflowPayloadV2::Profile { profile }) = response.result {
        app.close_dataset(&profile.dataset_id)?;
    }
    let report = app.compare_datasets(
        ComparisonRequest {
            left: ComparisonInput::SavedRun {
                project: root.clone(),
                run_id: id.clone(),
            },
            right: ComparisonInput::Source {
                path: input,
                read_options: Default::default(),
            },
            options: f.options(),
        },
        Default::default(),
    )?;
    assert_eq!((report.left_rows, report.right_rows), (4, 2));
    assert_eq!(
        report.columns[0].numeric.as_ref().unwrap().ks_distance,
        Some(1.)
    );
    let replay = app.replay_project_run(&root, &id, Default::default())?;
    assert!(!replay.failed, "{:?}", replay.run.error);
    if let Some(WorkflowPayloadV2::Profile { profile }) = replay.result {
        assert_eq!(profile.row_count, 4);
        app.close_dataset(&profile.dataset_id)?;
    }
    app.delete_project_run(&root, &replay.run_id)?;
    app.delete_project_run(&root, &id)?;
    assert!(app.open_project(&root)?.project.history.is_empty());
    assert!(copy.snapshot.exists());
    // A settings save from a stale UI snapshot must not resurrect deleted history.
    let mut stale = project.clone();
    stale.name = "Updated settings".into();
    app.save_project(&root, &stale)?;
    assert!(app.open_project(&root)?.project.history.is_empty());
    assert_eq!(app.open_project(&root)?.project.name, "Updated settings");
    Ok(())
}

#[test]
fn project_versions_and_precise_fingerprints_round_trip() -> Result<()> {
    let f = Fixture::new()?;
    let app = CassandraApp::default();
    let root = f.0.join("project");
    app.create_project(&root, "Test".into())?;
    let path = root.join("project.json");
    let mut manifest: serde_json::Value = serde_json::from_slice(&fs::read(&path)?)?;
    manifest["schema_version"] = serde_json::json!(999);
    fs::write(&path, serde_json::to_vec(&manifest)?)?;
    assert!(app.open_project(&root).is_err());
    let original = fs::read(&path)?;
    assert!(
        app.save_project(&root, &serde_json::from_value(manifest.clone())?)
            .is_err()
    );
    assert_eq!(original, fs::read(&path)?);
    let source = f.0.join("file.csv");
    fs::write(&source, "x\n1\n")?;
    let fingerprint = crate::execution::SourceFingerprint::read(&source)?;
    let mut json = serde_json::to_value(&fingerprint)?;
    json["modified_nanos"] = serde_json::json!(1);
    assert_eq!(
        serde_json::from_value::<crate::execution::SourceFingerprint>(json)?,
        fingerprint
    );
    Ok(())
}

#[test]
fn reference_project_restores_the_complete_workflow_and_rejects_changed_replay() -> Result<()> {
    let f = Fixture::new()?;
    let app = CassandraApp::default();
    let root = f.0.join("project");
    let input = f.0.join("source.csv");
    fs::write(&input, "id,value\n1,10\n2,\n3,30\n")?;
    app.create_project(&root, "Reference project".into())?;
    let run = |workflow| {
        app.run_project_workflow(
            &root,
            WorkflowRequestV2 {
                options: f.options(),
                workflow,
            },
            StorageMode::References,
            Default::default(),
        )
    };
    let opened = run(WorkflowV2::OpenDataset {
        path: input.clone(),
    })?;
    assert!(!opened.failed);
    let query = run(WorkflowV2::Query {
        request: QueryRequest {
            query: "SELECT * FROM data WHERE id > 1".into(),
            tables: vec![SqlTableInput {
                name: "data".into(),
                path: input.clone(),
                read_options: Some(Default::default()),
            }],
            output_path: None,
        },
    })?;
    assert!(!query.failed);
    let rules = f.0.join("rules.yaml");
    fs::write(&rules, "rules: [{type: not_null, column: value}]\n")?;
    let validation = run(WorkflowV2::Validation {
        dataset_path: input.clone(),
        rules_path: rules.clone(),
        strict: true,
    })?;
    assert!(validation.failed);
    assert!(validation.run.quality.is_some());
    let pipeline: PipelineConfig = serde_json::from_value(
        serde_json::json!({"name":"clean","sources":[{"name":"data","path":input}],"transformations":[{"action":"impute","column":"value","strategy":"mean"}],"sink":{"path":f.0.join("clean.parquet")},"quality":{"contract":rules,"mode":"enforce"}}),
    )?;
    let transformed = run(WorkflowV2::Pipeline {
        config: pipeline.clone(),
    })?;
    assert!(!transformed.failed, "{:?}", transformed.run.error);
    let mut project = app.open_project(&root)?.project;
    project.workspace = Some(projects::ProjectWorkspace {
        query: "SELECT * FROM data".into(),
        query_history: vec![projects::QueryHistoryEntry {
            id: "query-1".into(),
            query: "SELECT * FROM data WHERE id > 1".into(),
            tables: vec!["data".into()],
            executed_at: "2026-11-05T00:00:00Z".into(),
            status: projects::QueryHistoryStatus::Succeeded,
            job_id: Some("job-1".into()),
            duration_ms: Some(10),
            error: None,
        }],
        tables: vec!["data".into()],
        pipeline: Some(pipeline),
        contract: Some(Contract::from_file(&rules)?),
        contract_path: Some(rules),
        eda: Some(projects::ProjectEdaSettings {
            report_format: projects::EdaReportFormat::Static,
            report_directory: Some(root.join("reports")),
            plots_directory: None,
        }),
    });
    app.save_project(&root, &project)?;
    let restored = CassandraApp::default();
    let reopened = restored.open_project(&root)?;
    assert_eq!(reopened.project.history.len(), 4);
    let workspace = reopened.project.workspace.unwrap();
    assert_eq!(workspace.query, "SELECT * FROM data");
    assert_eq!(workspace.query_history.len(), 1);
    assert_eq!(workspace.query_history[0].duration_ms, Some(10));
    let mut legacy_workspace = serde_json::to_value(&workspace)?;
    legacy_workspace
        .as_object_mut()
        .unwrap()
        .remove("query_history");
    let legacy: projects::ProjectWorkspace = serde_json::from_value(legacy_workspace)?;
    assert!(legacy.query_history.is_empty());
    let eda = workspace.eda.unwrap();
    assert!(matches!(
        eda.report_format,
        projects::EdaReportFormat::Static
    ));
    assert_eq!(eda.report_directory, Some(root.join("reports")));
    let compared = restored.compare_datasets(
        ComparisonRequest {
            left: ComparisonInput::SavedRun {
                project: root.clone(),
                run_id: opened.run_id.clone(),
            },
            right: ComparisonInput::SavedRun {
                project: root.clone(),
                run_id: query.run_id.clone(),
            },
            options: f.options(),
        },
        Default::default(),
    )?;
    assert_eq!((compared.left_rows, compared.right_rows), (3, 2));
    fs::write(&input, "id,value\n999,999\n")?;
    assert!(
        restored
            .replay_project_run(&root, &opened.run_id, Default::default())
            .is_err()
    );
    assert!(restored.delete_project_run(&root, "../source").is_err());
    assert!(input.exists());
    Ok(())
}

#[test]
fn excel_sheet_selection_matches_incremental_reader() -> Result<()> {
    use std::io::Write;
    let f = Fixture::new()?;
    let path = f.0.join("sheets.xlsx");
    let mut zip = ::zip::ZipWriter::new(fs::File::create(&path)?);
    let files = [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#,
        ),
        (
            "xl/workbook.xml",
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="First" sheetId="1" r:id="rId1"/><sheet name="Second" sheetId="2" r:id="rId2"/></sheets></workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A2"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>id</t></is></c></row><row r="2"><c r="A2"><v>1</v></c></row></sheetData></worksheet>"#,
        ),
        (
            "xl/worksheets/sheet2.xml",
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:A2"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>id</t></is></c></row><row r="2"><c r="A2"><v>99</v></c></row></sheetData></worksheet>"#,
        ),
    ];
    for (name, content) in files {
        zip.start_file(name, ::zip::write::SimpleFileOptions::default())?;
        zip.write_all(content.as_bytes())?;
    }
    zip.finish()?;
    let options = SourceReadOptions {
        sheet: Some("Second".into()),
        ..Default::default()
    };
    let ctx = ExecutionContext::new(f.options(), Default::default())?;
    let eager = load_data_with_options(&path, None, Some(&options))?;
    let chunked = source::prepare_with_options(&path, &ctx, Some(&options))?.collect()?;
    assert_eq!(eager.column("id")?.f64()?.get(0), Some(99.));
    assert!(eager.equals_missing(&chunked));
    Ok(())
}
