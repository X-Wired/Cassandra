use super::*;

#[test]
fn model_catalog_matches_wire_contract_and_task_validation() {
    let catalog: BTreeMap<String, Vec<serde_json::Value>> =
        serde_json::from_str(include_str!("../../../apps/ml-worker/test_models.json")).unwrap();
    for (name, models) in catalog {
        let task: Task = serde_json::from_value(serde_json::json!(name)).unwrap();
        for value in models {
            let model: Model = serde_json::from_value(value.clone()).unwrap();
            assert!(model.valid(task), "{value}");
            assert_eq!(model.algorithm(), value["algorithm"].as_str().unwrap());
            let encoded = serde_json::to_value(model).unwrap();
            for (key, expected) in value.as_object().unwrap() {
                if expected.is_number() {
                    assert_eq!(encoded[key].as_f64(), expected.as_f64());
                } else {
                    assert_eq!(&encoded[key], expected);
                }
            }
            for other in [Task::Classification, Task::Regression, Task::Clustering] {
                let shared = matches!(
                    model,
                    Model::RandomForest { .. }
                        | Model::DecisionTree { .. }
                        | Model::ExtraTrees { .. }
                        | Model::GradientBoosting { .. }
                        | Model::KNearestNeighbors { .. }
                );
                assert_eq!(
                    model.valid(other),
                    other == task || (shared && other != Task::Clustering)
                );
            }
        }
    }
}

#[test]
fn model_parameters_reject_invalid_bounds_and_enum_values() {
    for value in [
        serde_json::json!({"algorithm":"elastic_net","alpha":1,"l1_ratio":0,"max_iter":1000}),
        serde_json::json!({"algorithm":"gradient_boosting","estimators":100,"depth":3,"learning_rate":0,"subsample":1}),
        serde_json::json!({"algorithm":"k_nearest_neighbors","neighbors":0,"weights":"uniform","p":2}),
        serde_json::json!({"algorithm":"mean_shift","bandwidth":0,"bin_seeding":true,"max_iter":300}),
        serde_json::json!({"algorithm":"mini_batch_k_means","clusters":3,"batch_size":1,"max_iter":100}),
    ] {
        let model: Model = serde_json::from_value(value).unwrap();
        assert!(
            [Task::Classification, Task::Regression, Task::Clustering]
                .into_iter()
                .all(|task| !model.valid(task))
        );
    }
    for value in [
        serde_json::json!({"algorithm":"svm_classifier","c":1,"kernel":"invalid","gamma":"scale","degree":3}),
        serde_json::json!({"algorithm":"k_nearest_neighbors","neighbors":5,"weights":"invalid","p":2}),
        serde_json::json!({"algorithm":"bisecting_k_means","clusters":3,"strategy":"invalid","max_iter":100}),
        serde_json::json!({"algorithm":"decision_tree","depth":2.5,"min_samples_leaf":1}),
    ] {
        assert!(serde_json::from_value::<Model>(value).is_err());
    }
    assert!(
        !Model::GaussianNaiveBayes {
            var_smoothing: f64::NAN
        }
        .valid(Task::Classification)
    );
    assert!(
        !Model::Ridge {
            alpha: f64::INFINITY
        }
        .valid(Task::Regression)
    );
}

fn source(workspace: &Workspace, id: &str, contents: &str) -> projects::CatalogEntry {
    let path = workspace.path.join(format!("{id}.csv"));
    fs::write(&path, contents).unwrap();
    projects::CatalogEntry {
        id: id.into(),
        alias: id.into(),
        fingerprint: Some(SourceFingerprint::read(&path).unwrap()),
        path,
        read_options: Default::default(),
        database: None,
    }
}

fn request(sources: Vec<projects::CatalogEntry>) -> Request {
    Request {
        sources,
        combine: Combine::Append,
        task: Task::Regression,
        predictors: vec!["value".into()],
        target: Some("target".into()),
        split: Split::Random { test_percent: 20 },
        seed: 42,
        models: vec![Model::Ridge { alpha: 1. }],
    }
}

fn report(request: Request) -> Report {
    Report {
        protocol: PROTOCOL,
        summary: Summary {
            id: "test".into(),
            started_unix_ms: 0,
            task: request.task,
            status: Status::Failed,
            models: vec![],
        },
        request,
        fingerprints: vec![],
        snapshots: vec![],
        sources: vec![],
        joins: vec![],
        versions: BTreeMap::new(),
        training: None,
        error: None,
    }
}

fn execution(root: &Workspace) -> ExecutionContext {
    ExecutionContext::new(
        ExecutionOptions {
            mode: ExecutionMode::Chunked,
            temp_dir: Some(root.path.clone()),
            ..Default::default()
        },
        Default::default(),
    )
    .unwrap()
}

fn prepare(ctx: &ExecutionContext, report: &mut Report) -> Result<()> {
    report.request.validate()?;
    report.fingerprints = data::fingerprints(&report.request)?;
    let paths = report
        .fingerprints
        .iter()
        .map(|f| (f.path.clone(), f.path.clone()))
        .collect();
    data::prepare(ctx, report, &paths)
}

#[test]
fn append_projects_columns_and_rejects_incompatible_or_changed_sources() {
    let workspace = Workspace::new(None).unwrap();
    let one = source(&workspace, "one", "value,target,extra\n1,2,x\n3,4,y\n");
    let two = source(&workspace, "two", "target,value\n6,5\n8,7\n");
    let mut valid = report(request(vec![one.clone(), two]));
    let ctx = execution(&workspace);
    prepare(&ctx, &mut valid).unwrap();
    let frame =
        crate::core::loader::load_data(&ctx.workspace.path.join("data.parquet"), None).unwrap();
    assert_eq!(frame.shape(), (4, 2));
    assert_eq!(
        frame
            .column("value")
            .unwrap()
            .i64()
            .unwrap()
            .into_no_null_iter()
            .collect::<Vec<_>>(),
        vec![1, 3, 5, 7]
    );

    let text = source(&workspace, "text", "value,target\nword,2\n");
    let mut invalid = report(request(vec![one.clone(), text]));
    let error = prepare(&execution(&workspace), &mut invalid).unwrap_err();
    assert!(error.to_string().contains("incompatible types"));
    fs::write(&one.path, "value,target\n100,200\n").unwrap();
    let error = prepare(&execution(&workspace), &mut report(request(vec![one]))).unwrap_err();
    assert!(matches!(
        error.downcast_ref(),
        Some(ExecutionError::SourceChanged(_))
    ));
}

#[test]
fn chained_composite_joins_report_cardinality_and_bound_expansion() {
    let workspace = Workspace::new(None).unwrap();
    let one = source(
        &workspace,
        "one",
        "id,region,target\n1,west,10\n2,east,20\n2,west,30\n",
    );
    let two = source(
        &workspace,
        "two",
        "key,region,group\n1,west,100\n2,west,200\n3,east,300\n",
    );
    let three = source(&workspace, "three", "group,value\n100,1\n200,2\n200,3\n");
    let mut request = request(vec![one, two, three]);
    request.predictors = vec!["three:value".into()];
    request.target = Some("one:target".into());
    request.combine = Combine::Join {
        base_id: "one".into(),
        steps: vec![
            JoinStep {
                source_id: "two".into(),
                how: JoinKind::Left,
                cardinality: Cardinality::OneToOne,
                keys: vec![
                    KeyPair {
                        left: "one:id".into(),
                        right: "key".into(),
                    },
                    KeyPair {
                        left: "one:region".into(),
                        right: "region".into(),
                    },
                ],
            },
            JoinStep {
                source_id: "three".into(),
                how: JoinKind::Inner,
                cardinality: Cardinality::OneToMany,
                keys: vec![KeyPair {
                    left: "two:group".into(),
                    right: "group".into(),
                }],
            },
        ],
    };
    let mut valid = report(request.clone());
    let ctx = execution(&workspace);
    prepare(&ctx, &mut valid).unwrap();
    assert_eq!(
        (
            valid.joins[0].output_rows,
            valid.joins[0].unmatched_left,
            valid.joins[0].discarded_left
        ),
        (3, 1, 0)
    );
    assert_eq!(
        (
            valid.joins[1].output_rows,
            valid.joins[1].matched_left,
            valid.joins[1].discarded_left
        ),
        (3, 2, 1)
    );
    let frame =
        crate::core::loader::load_data(&ctx.workspace.path.join("data.parquet"), None).unwrap();
    assert_eq!(
        frame
            .column("three:value")
            .unwrap()
            .i64()
            .unwrap()
            .into_no_null_iter()
            .collect::<Vec<_>>(),
        vec![1, 2, 3]
    );
    if let Combine::Join { steps, .. } = &mut request.combine {
        steps[1].cardinality = Cardinality::OneToOne;
    }
    let error = prepare(&execution(&workspace), &mut report(request)).unwrap_err();
    assert!(error.to_string().contains("Right keys are repeated"));

    let repeated: String = (0..12).map(|i| format!("1,{i}\n")).collect();
    let left = source(&workspace, "left", &format!("key,target\n{repeated}"));
    let right = source(&workspace, "right", &format!("key,value\n{repeated}"));
    let mut request = self::request(vec![left, right]);
    request.predictors = vec!["right:value".into()];
    request.target = Some("left:target".into());
    request.combine = Combine::Join {
        base_id: "left".into(),
        steps: vec![JoinStep {
            source_id: "right".into(),
            how: JoinKind::Inner,
            cardinality: Cardinality::ManyToMany,
            keys: vec![KeyPair {
                left: "left:key".into(),
                right: "key".into(),
            }],
        }],
    };
    let mut ctx = execution(&workspace);
    ctx.limits.memory_bytes = 4096;
    let error = prepare(&ctx, &mut report(request)).unwrap_err();
    assert!(matches!(
        error.downcast_ref(),
        Some(ExecutionError::ResourceLimit(_))
    ));
    assert!(!ctx.workspace.path.join("data.parquet").exists());
}

#[test]
#[ignore = "requires a frozen service in CASSANDRA_ML_TEST_WORKER"]
fn packaged_ml_training_history_export_and_cancel() {
    let worker = PathBuf::from(std::env::var_os("CASSANDRA_ML_TEST_WORKER").unwrap());
    assert!(capabilities(&worker).available);
    let workspace = Workspace::new(None).unwrap();
    let mut contents = "value,target\n".to_owned();
    for x in 0..100 {
        contents.push_str(&format!("{x},{}\n", x * 2));
    }
    let entry = source(&workspace, "table", &contents);
    let service = CassandraApp::default();
    service
        .create_project(&workspace.path, "ML fixture".into())
        .unwrap();
    let store = Store::Project {
        root: workspace.path.clone(),
        default_mode: projects::StorageMode::Snapshots,
    };
    let mut request = request(vec![entry]);
    request.models.push(Model::RandomForest {
        trees: 10,
        depth: 4,
    });
    let mut phases = Vec::new();
    let trained = service
        .train_ml(
            request.clone(),
            store.clone(),
            &worker,
            Default::default(),
            |stage, _| {
                phases.push(stage.to_owned());
            },
        )
        .unwrap();
    assert!(
        matches!(trained.summary.status, Status::Succeeded),
        "{trained:#?}"
    );
    assert!(phases.iter().any(|stage| stage == "evaluating"));
    assert_eq!(trained.snapshots.len(), 1);
    let history = store.list().unwrap();
    assert_eq!(history[0].id, trained.summary.id);
    let reopened = store.read(&history[0].id).unwrap().training.unwrap();
    assert_eq!(
        (
            reopened.train_rows,
            reopened.test_rows,
            reopened.models.len()
        ),
        (80, 20, 2)
    );
    let output = workspace.path.join("export.zip");
    store.export(&history[0].id, 0, &output).unwrap();
    let mut zip = zip::ZipArchive::new(fs::File::open(output).unwrap()).unwrap();
    assert!(zip.by_name("model.skops").unwrap().size() > 0);
    assert!(zip.by_name("metadata.json").unwrap().size() > 0);

    let cancel = Arc::new(AtomicBool::new(false));
    let cancelled = service
        .train_ml(
            request,
            store.clone(),
            &worker,
            cancel.clone(),
            |stage, _| {
                if stage == "fitting" {
                    cancel.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            },
        )
        .unwrap();
    assert!(matches!(cancelled.summary.status, Status::Cancelled));
    assert!(cancelled.training.is_none());
    assert_eq!(store.list().unwrap().len(), 2);
}
