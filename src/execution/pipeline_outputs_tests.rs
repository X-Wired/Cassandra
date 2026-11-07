use super::*;
use crate::{
    app::{
        CassandraApp,
        v2::{WorkflowPayloadV2, WorkflowRequestV2, WorkflowV2},
    },
    engine::pipeline::{PipelineConfig, PipelineEngine},
};

fn fixture(root: &storage::Workspace) -> Result<PipelineConfig> {
    fs::write(
        root.path.join("input.csv"),
        "id,amount\n1,10\n2,20\n3,30\n4,40\n5,50\n",
    )?;
    Ok(serde_json::from_value(serde_json::json!({
        "sources": [{ "name": "data", "path": root.path.join("input.csv") }],
        "transformations": [{ "action": "filter", "column": "amount", "op": "gte", "value": 20 }],
        "sink": { "path": root.path.join("high.parquet") },
        "outputs": [
            { "name": "High", "path": root.path.join("high.parquet"), "transformations": [{ "action": "filter", "column": "amount", "op": "gte", "value": 40 }] },
            { "name": "Raw low", "path": root.path.join("low.parquet"), "from_step": 0, "transformations": [{ "action": "filter", "column": "amount", "op": "lt", "value": 20 }] },
            { "name": "First prepared", "path": root.path.join("first.parquet"), "transformations": [{ "action": "limit", "n": 1 }] }
        ]
    }))?)
}
fn request(config: PipelineConfig, mode: ExecutionMode) -> WorkflowRequestV2 {
    WorkflowRequestV2 {
        workflow: WorkflowV2::Pipeline { config },
        options: ExecutionOptions {
            mode,
            batch_rows: 2,
            ..Default::default()
        },
    }
}

#[test]
fn multiple_pipeline_outputs_apply_independent_rules_and_shared_prefixes() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let config = fixture(&root)?;
    assert!(
        config
            .outputs
            .iter()
            .all(|output| output.sink.compression == "uncompressed")
    );
    let app = CassandraApp::default();
    for mode in [ExecutionMode::InMemory, ExecutionMode::Chunked] {
        let response = app.run_workflow_v2(request(config.clone(), mode), Default::default())?;
        assert!(!response.failed, "{:?}", response.run.error);
        assert_eq!(response.run.outputs.len(), 3);
        assert_eq!(response.run.rows_written, Some(4));
        let Some(WorkflowPayloadV2::Pipeline {
            profile, outputs, ..
        }) = response.result
        else {
            panic!("Pipeline result missing")
        };
        assert_eq!(profile.row_count, 2);
        assert_eq!(
            outputs.iter().map(|output| output.rows).collect::<Vec<_>>(),
            vec![2, 1, 1]
        );
        assert!(outputs.iter().all(|output| output.published));
        let high = crate::core::loader::load_data(&root.path.join("high.parquet"), None)?;
        let low = crate::core::loader::load_data(&root.path.join("low.parquet"), None)?;
        assert_eq!(
            high.column("amount")?
                .i64()?
                .into_no_null_iter()
                .collect::<Vec<_>>(),
            vec![40, 50]
        );
        assert_eq!(
            low.column("amount")?
                .i64()?
                .into_no_null_iter()
                .collect::<Vec<_>>(),
            vec![10]
        );
        app.close_dataset(&profile.dataset_id)?;
    }
    Ok(())
}

#[test]
fn multiple_pipeline_outputs_enforce_all_contracts_before_publication() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let mut config = fixture(&root)?;
    config.outputs.truncate(2);
    for output in &config.outputs {
        fs::write(&output.sink.path, b"previous output")?;
    }
    fs::write(
        root.path.join("contract.yaml"),
        "rules:\n- {type: row_count, min: 10}\n",
    )?;
    config.outputs[1].quality = Some(crate::engine::pipeline::PipelineQualityGate {
        contract: root.path.join("contract.yaml"),
        mode: crate::engine::pipeline::QualityGateMode::Enforce,
    });
    let app = CassandraApp::default();
    let response = app.run_workflow_v2(
        request(config.clone(), ExecutionMode::Chunked),
        Default::default(),
    )?;
    assert!(response.failed);
    assert!(response.run.outputs.is_empty());
    let Some(WorkflowPayloadV2::Pipeline {
        profile, outputs, ..
    }) = response.result
    else {
        panic!("Failed contract report missing")
    };
    assert!(!outputs[1].quality.as_ref().unwrap().all_passed);
    assert!(outputs.iter().all(|output| !output.published));
    for output in &config.outputs {
        assert_eq!(fs::read(&output.sink.path)?, b"previous output");
    }
    assert!(!fs::read_dir(&root.path)?.any(|entry| {
        entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .ends_with(".staging")
    }));
    app.close_dataset(&profile.dataset_id)?;
    config.outputs[1].quality.as_mut().unwrap().mode =
        crate::engine::pipeline::QualityGateMode::Report;
    let response =
        app.run_workflow_v2(request(config, ExecutionMode::Chunked), Default::default())?;
    assert!(!response.failed);
    let Some(WorkflowPayloadV2::Pipeline {
        profile, outputs, ..
    }) = response.result
    else {
        panic!("Pipeline result missing")
    };
    assert!(outputs.iter().all(|output| output.published));
    assert!(!outputs[1].quality.as_ref().unwrap().all_passed);
    app.close_dataset(&profile.dataset_id)?;
    Ok(())
}

#[test]
fn multiple_pipeline_outputs_reject_invalid_targets_and_keep_legacy_support() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let original = fixture(&root)?;
    let app = CassandraApp::default();
    for variant in 0..4 {
        let mut config = original.clone();
        match variant {
            0 => config.outputs[1].sink.path = config.outputs[0].sink.path.clone(),
            1 => config.outputs[1].from_step = Some(5),
            2 => config.outputs[1].sink.path = config.sources[0].path.clone(),
            _ => config.outputs[1].sink.path = config.outputs[0].sink.path.join("child.parquet"),
        }
        assert!(
            app.inspect_workflow(&request(config, ExecutionMode::Chunked))
                .is_err()
        );
    }
    let primary = PipelineEngine::execute(&original)?;
    #[cfg(windows)]
    {
        let mut collision = original.clone();
        collision.outputs[1].sink.path = root.path.join("HIGH.PARQUET");
        assert!(collision.validate_outputs().is_err());
    }
    assert_eq!(primary.height(), 2);
    PipelineEngine::publish_result(&original, &primary, || false)?;
    assert_eq!(
        crate::core::loader::load_data(&root.path.join("low.parquet"), None)?.height(),
        1
    );
    assert!(PipelineEngine::publish_result(&original, &primary, || true).is_err());
    let legacy: PipelineConfig = serde_json::from_value(
        serde_json::json!({ "sources": [{"name":"data", "path":root.path.join("input.csv")}], "sink": {"path":root.path.join("legacy.parquet")} }),
    )?;
    assert!(legacy.outputs.is_empty());
    assert_eq!(legacy.sink.compression, "uncompressed");
    let response =
        app.run_workflow_v2(request(legacy, ExecutionMode::Chunked), Default::default())?;
    assert!(!response.failed);
    if let Some(WorkflowPayloadV2::Pipeline {
        profile, outputs, ..
    }) = response.result
    {
        assert_eq!(outputs.len(), 1);
        app.close_dataset(&profile.dataset_id)?;
    } else {
        panic!("Legacy pipeline result missing");
    }
    Ok(())
}
