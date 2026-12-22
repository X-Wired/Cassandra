use super::*;

fn configuration(path: &Path) -> Request {
    serde_json::from_value(serde_json::json!({
        "engine": "pytorch", "device": "cpu", "task": "regression",
        "source": {
            "id": "input", "alias": "training_data", "path": path,
            "fingerprint": crate::execution::SourceFingerprint::read(path).unwrap(),
            "read_options": {"separator": ";"}
        },
        "target": "target", "predictors": ["x", "flag"],
        "hidden_layers": [{"units": 8, "activation": "relu"}],
        "training": {"optimizer":"adam", "learning_rate":0.025, "epochs": 8,
            "batch_size":16, "seed":42, "validation_percent":15, "test_percent":15}
    }))
    .unwrap()
}

fn fixture() -> (Workspace, Request) {
    let workspace = Workspace::new(None).unwrap();
    let path = workspace.path.join("training.csv");
    let mut csv = "x;flag;group;target\n".to_owned();
    for row in -64..64i32 {
        let group = ["a", "b", "c"][row.rem_euclid(3) as usize];
        csv.push_str(&format!(
            "{};{};{};{}\n",
            row,
            row % 2 == 0,
            group,
            row * 2 + 3
        ));
    }
    fs::write(&path, csv).unwrap();
    let request = configuration(&path);
    (workspace, request)
}

#[test]
fn validates_sources_devices_training_bounds_and_projects_selected_columns() {
    let (_workspace, mut request) = fixture();
    request.validate().unwrap();
    let ctx = ExecutionContext::new(Default::default(), Default::default()).unwrap();
    assert_eq!(
        prepare(&ctx, &request, &request.source.path).unwrap(),
        (128, vec![false, false])
    );
    request.predictors.push("group".into());
    assert_eq!(
        prepare(&ctx, &request, &request.source.path).unwrap().1,
        vec![false, false, true]
    );
    request.task = Task::Regression;
    request.target = "group".into();
    request.predictors.pop();
    assert!(prepare(&ctx, &request, &request.source.path).is_err());
    request.task = Task::Classification;
    assert!(prepare(&ctx, &request, &request.source.path).is_ok());
    request.target = "target".into();
    request.task = Task::Regression;
    request.engine = Engine::Tensorflow;
    request.device = "cuda:0".into();
    assert!(request.validate().is_err());
    request.device = "cpu".into();
    request.predictors.push(request.target.clone());
    assert!(request.validate().is_err());
    request.predictors.pop();
    request.training.epochs = 201;
    assert!(request.validate().is_err());
    request.training.epochs = 8;
    request.data_options = Some(data_techniques());
    request.validate().unwrap();
    request
        .data_options
        .as_mut()
        .unwrap()
        .k_means
        .as_mut()
        .unwrap()
        .clusters = 1;
    assert!(request.validate().is_err());
}

#[test]
fn encoded_width_counts_categories_and_rejects_mismatched_text_columns() {
    let (_workspace, request) = fixture();
    let mut preprocessing = Preprocessing {
        mean: vec![0.0, 0.0],
        scale: vec![1.0, 1.0],
        target_mean: 0.0,
        target_scale: 1.0,
        categories: None,
        k_means: None,
    };
    assert_eq!(preprocessing.encoded_width(2), 2);
    preprocessing.categories = Some(vec![None, Some(vec!["a".into(), "b".into(), "c".into()])]);
    assert_eq!(preprocessing.encoded_width(2), 4);
    assert!(preprocessing.is_text(1) && !preprocessing.is_text(0));
    let mut report = Report {
        protocol: PROTOCOL,
        summary: Summary {
            id: "1".into(),
            started_unix_ms: 0,
            engine: Engine::Pytorch,
            task: Task::Regression,
            status: Status::Succeeded,
            source_alias: "data".into(),
        },
        request,
        snapshot: None,
        version: Some("1".into()),
        device: None,
        partitions: Some(Partitions {
            train_rows: 1,
            validation_rows: 1,
            test_rows: 1,
            excluded_rows: 0,
            labels: vec![],
        }),
        epochs: vec![],
        outcome: None,
        error: None,
        error_code: None,
    };
    report.request.hidden_layers = vec![Layer {
        units: 2,
        activation: Activation::Relu,
    }];
    let outcome = Outcome {
        evaluation: Evaluation::Regression {
            mae: 0.0,
            rmse: 0.0,
            points: vec![[0.0, 0.0]],
        },
        weights: vec![vec![vec![0.0; 4]; 2], vec![vec![0.0; 2]]],
        preprocessing,
        selection: None,
    };
    worker::validate_outcome(&report, &outcome, &[false, true]).unwrap();
    assert!(worker::validate_outcome(&report, &outcome, &[true, false]).is_err());
    assert!(worker::validate_outcome(&report, &outcome, &[false, false]).is_err());
}

#[test]
fn scoring_requires_a_trained_run() {
    let (workspace, request) = fixture();
    let store = Store::Session(Arc::new(Workspace::new(None).unwrap()));
    let report = CassandraApp::default()
        .train_neural(
            request.clone(),
            store.clone(),
            &workspace.path.join("missing.exe"),
            Default::default(),
            |_| {},
        )
        .unwrap();
    let score = |output: &Path| {
        CassandraApp::default()
            .score_neural(
                &store,
                &report.summary.id,
                request.source.clone(),
                output,
                &workspace.path.join("missing.exe"),
                Default::default(),
                |_| {},
            )
            .unwrap_err()
            .to_string()
    };
    assert_eq!(
        score(&workspace.path.join("out.csv")),
        "This run has no trained model"
    );
}

fn data_techniques() -> DataOptions {
    DataOptions {
        k_means: Some(KMeansOptions {
            clusters: 3,
            initialization: KMeansInitialization::Random,
            features: ClusterFeatures::Membership,
            max_iterations: 25,
        }),
        overfitting: Some(OverfittingOptions {
            dropout_rate: 0.2,
            l2: 0.01,
            early_stopping: Some(EarlyStoppingOptions {
                patience: 2,
                min_delta: 100.0,
            }),
        }),
    }
}

#[test]
fn records_changed_source_errors_without_opening_a_worker() {
    let (workspace, request) = fixture();
    fs::write(&request.source.path, "x;flag;target\n1;true;3\n").unwrap();
    let report = CassandraApp::default()
        .train_neural(
            request,
            Store::Session(Arc::new(Workspace::new(None).unwrap())),
            &workspace.path.join("missing.exe"),
            Default::default(),
            |_| {},
        )
        .unwrap();
    assert_eq!(report.summary.status, Status::Failed);
    assert_eq!(report.error_code.as_deref(), Some("source_changed"));
    assert!(report.outcome.is_none());
}

#[test]
#[ignore = "requires the two packaged workers in CASSANDRA_TEST_NEURAL_PYTORCH and CASSANDRA_TEST_NEURAL_TENSORFLOW"]
fn packaged_neural_workers_train_export_and_cancel() {
    for (engine, variable) in [
        (Engine::Pytorch, "CASSANDRA_TEST_NEURAL_PYTORCH"),
        (Engine::Tensorflow, "CASSANDRA_TEST_NEURAL_TENSORFLOW"),
    ] {
        let (workspace, mut request) = fixture();
        let executable = PathBuf::from(std::env::var_os(variable).unwrap());
        let found = capabilities(engine, &executable);
        assert!(found.data_techniques && found.text_predictors && found.scoring);
        request.engine = engine;
        request.predictors.push("group".into());
        request.data_options = Some(data_techniques());
        let application = CassandraApp::default();
        let root = workspace.path.join("project");
        let mut project = application
            .create_project(&root, "Neural lab".into())
            .unwrap()
            .project;
        project.catalog.push(request.source.clone());
        project.storage_mode = Some(projects::StorageMode::Snapshots);
        application.save_project(&root, &project).unwrap();
        let store = Store::Project {
            root: root.clone(),
            default_mode: projects::StorageMode::References,
        };
        let report = application
            .train_neural(
                request.clone(),
                store.clone(),
                &executable,
                Default::default(),
                |_| {},
            )
            .unwrap();
        assert_eq!(
            report.summary.status,
            Status::Succeeded,
            "{:?}",
            report.error
        );
        assert!(report.snapshot.as_ref().unwrap().snapshot.is_file());
        assert_eq!(report.epochs.len(), 3);
        let outcome = report.outcome.as_ref().unwrap();
        assert!(outcome.selection.as_ref().unwrap().stopped_early);
        // x, flag, three one-hot group columns and three K-means features.
        assert_eq!(outcome.weights[0][0].len(), 2 + 3 + 3);
        let categories = outcome.preprocessing.categories.as_ref().unwrap();
        assert_eq!(categories[2].as_ref().unwrap().len(), 3);
        let id = report.summary.id;
        assert_eq!(store.list().unwrap()[0].id, id);
        let reopened = CassandraApp::default().open_project(&root).unwrap();
        assert_eq!(reopened.project.catalog[0].id, "input");
        assert_eq!(store.read(&id).unwrap().summary.status, Status::Succeeded);
        let output = workspace.path.join("model.zip");
        store.export(&id, &output).unwrap();
        assert!(store.export(&id, &output).is_err());
        let mut zip = ::zip::ZipArchive::new(File::open(output).unwrap()).unwrap();
        assert!(zip.by_name(engine.model_file()).unwrap().size() > 0);
        let metadata: serde_json::Value =
            serde_json::from_reader(zip.by_name("metadata.json").unwrap()).unwrap();
        assert_eq!(
            metadata["preprocessing"]["k_means"]["features"],
            "membership"
        );
        assert_eq!(metadata["data_options"]["overfitting"]["dropout_rate"], 0.2);
        let mut groups: Vec<_> = metadata["preprocessing"]["categories"][2]
            .as_array()
            .unwrap()
            .iter()
            .map(|value| value.as_str().unwrap())
            .collect();
        groups.sort_unstable();
        assert_eq!(groups, ["a", "b", "c"]);

        let scoring_path = workspace.path.join("scoring.csv");
        fs::write(
            &scoring_path,
            "id;x;flag;group;predicted_target\n1;10;true;a;x\n2;-5;false;zzz;y\n3;;true;;z\n",
        )
        .unwrap();
        let scoring_source = projects::CatalogEntry {
            id: "scoring".into(),
            alias: "scoring".into(),
            path: scoring_path.clone(),
            read_options: request.source.read_options.clone(),
            fingerprint: Some(crate::execution::SourceFingerprint::read(&scoring_path).unwrap()),
            database: None,
        };
        let score = |source: &projects::CatalogEntry, output: &Path| {
            application.score_neural(
                &store,
                &id,
                source.clone(),
                output,
                &executable,
                Default::default(),
                |_| {},
            )
        };
        let predictions = workspace.path.join("predictions.csv");
        let unregistered = score(&scoring_source, &predictions).unwrap_err();
        assert!(
            unregistered
                .to_string()
                .contains("no longer in the project catalog")
        );
        let mut project = application.open_project(&root).unwrap().project;
        project.catalog.push(scoring_source.clone());
        application.save_project(&root, &project).unwrap();
        assert!(score(&scoring_source, &scoring_path).is_err());
        assert!(score(&scoring_source, &workspace.path.join("out.txt")).is_err());
        let scored = score(&scoring_source, &predictions).unwrap();
        assert_eq!(scored.rows, 3);
        assert_eq!(scored.prediction, "predicted_target_2");
        assert_eq!(scored.probability, None);
        let written = fs::read_to_string(&predictions).unwrap();
        let mut lines = written.lines();
        assert_eq!(
            lines.next().unwrap(),
            "id;x;flag;group;predicted_target;predicted_target_2".replace(';', ",")
        );
        let first: Vec<_> = lines.next().unwrap().split(',').collect();
        assert_eq!(first[..5], ["1", "10", "true", "a", "x"]);
        assert!(first[5].parse::<f64>().unwrap().is_finite());
        assert_eq!(written.lines().count(), 4);
        let parquet = workspace.path.join("predictions.parquet");
        assert_eq!(score(&scoring_source, &parquet).unwrap().rows, 3);
        assert!(regular_file(&parquet).is_ok());

        request.training.epochs = 200;
        let store = Store::Session(Arc::new(Workspace::new(None).unwrap()));
        let cancel = Arc::new(AtomicBool::new(false));
        let report = application
            .train_neural(
                request,
                store.clone(),
                &executable,
                cancel.clone(),
                |event| {
                    if matches!(event, Progress::Epoch { .. }) {
                        cancel.store(true, std::sync::atomic::Ordering::Relaxed);
                    }
                },
            )
            .unwrap();
        assert_eq!(
            report.summary.status,
            Status::Cancelled,
            "{:?}",
            report.error
        );
        assert_eq!(report.epochs.len(), 1);
        assert!(report.outcome.is_none());
        assert_eq!(store.read(&report.summary.id).unwrap().epochs.len(), 1);
    }
}
