use super::*;
use crate::{
    app::{
        CassandraApp, ConvertRequest,
        v2::{WorkflowPayloadV2, WorkflowRequestV2, WorkflowV2},
    },
    engine::{
        pipeline::PipelineEngine,
        quality::{Contract, QualityEngine},
    },
};

fn context(batch: usize) -> Result<ExecutionContext> {
    ExecutionContext::new(
        ExecutionOptions {
            mode: ExecutionMode::Chunked,
            batch_rows: batch,
            ..Default::default()
        },
        Default::default(),
    )
}
fn run(
    app: &CassandraApp,
    workflow: WorkflowV2,
    batch: usize,
) -> Result<crate::app::v2::WorkflowResponseV2> {
    app.run_workflow_v2(
        WorkflowRequestV2 {
            options: ExecutionOptions {
                mode: ExecutionMode::Chunked,
                batch_rows: batch,
                ..Default::default()
            },
            workflow,
        },
        Default::default(),
    )
}

#[test]
fn complete_batches_paging_and_owned_cleanup() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let input = root.path.join("input.csv");
    fs::write(
        &input,
        format!(
            "id,text\n{}",
            (0..131)
                .map(|i| format!("{i},value_{i}\n"))
                .collect::<String>()
        ),
    )?;
    let app = CassandraApp::default();
    for batch in [1, 7, 65_536] {
        let response = run(
            &app,
            WorkflowV2::OpenDataset {
                path: input.clone(),
            },
            batch,
        )?;
        assert!(!response.failed, "{:?}", response.run.error);
        let Some(WorkflowPayloadV2::Profile { profile }) = response.result else {
            panic!("profile missing")
        };
        assert_eq!(profile.row_count, 131);
        assert_eq!(profile.exact_columns[0].mean, Some(65.0));
        assert_eq!(profile.sample_profile.row_count, 131);
        let page = app.preview(&profile.dataset_id, 125, 100)?;
        assert_eq!(page.row_count, 6);
        assert_eq!(page.total_rows, 131);
        assert_eq!(page.rows[0][0], "125");
        assert!(app.preview(&profile.dataset_id, 131, 100)?.rows.is_empty());
        app.close_dataset(&profile.dataset_id)?;
        assert!(app.preview(&profile.dataset_id, 0, 1).is_err());
    }
    Ok(())
}

#[test]
fn global_operations_match_eager_across_boundaries() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    fs::write(
        root.path.join("input.csv"),
        "id,region,amount\n1,a,10\n2,b,\n3,a,1000\n4,b,20\n1,a,10\n5,c,30\n",
    )?;
    fs::write(
        root.path.join("regions.csv"),
        "region,label\na,A\na,A2\nb,B\nc,C\n",
    )?;
    let config = root.path.join("pipeline.yaml");
    fs::write(
        &config,
        "sources:\n - {name: data, path: input.csv}\n - {name: labels, path: regions.csv}\njoins:\n - {left: data, right: labels, on: [region], how: left}\ntransformations:\n - {action: impute, column: amount, strategy: median}\n - {action: winsorize, column: amount, lower: 0.25, upper: 0.75}\n - {action: derive, column: doubled, expression: 'amount * 2'}\n - {action: drop_duplicates, columns: [id, label]}\nsink: {path: output.parquet}\n",
    )?;
    let app = CassandraApp::default();
    let config = app.load_pipeline(&config)?;
    let expected = PipelineEngine::execute(&config)?.sort(["id", "label"], Default::default())?;
    for batch in [1, 2, 7] {
        let ctx = context(batch)?;
        let plan = crate::engine::pipeline::chunked::execute(&config, &ctx)?;
        let actual = plan
            .collect_with_engine(Engine::Streaming)?
            .unwrap_single()
            .sort(["id", "label"], Default::default())?;
        assert!(
            actual.equals_missing(&expected),
            "{actual:?} != {expected:?}"
        );
    }
    Ok(())
}

#[test]
fn contract_gate_retains_report_without_replacing_output() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    fs::write(root.path.join("rows.csv"), "id\n1\n1\n2\n")?;
    fs::write(
        root.path.join("contract.yaml"),
        "rules:\n - {type: unique, column: id}\n - {type: row_count, min: 3, max: 3}\n",
    )?;
    let output = root.path.join("out.parquet");
    fs::write(&output, b"original")?;
    let config = root.path.join("pipeline.yaml");
    fs::write(
        &config,
        "sources: [{name: data, path: rows.csv}]\nsink: {path: out.parquet}\nquality: {contract: contract.yaml, mode: enforce}\n",
    )?;
    let app = CassandraApp::default();
    let config = app.load_pipeline(&config)?;
    assert!(config.quality.as_ref().unwrap().contract.is_absolute());
    let response = run(
        &app,
        WorkflowV2::Pipeline {
            config: config.clone(),
        },
        1,
    )?;
    assert!(response.failed);
    assert_eq!(response.run.status, "failed");
    assert_eq!(response.run.quality.as_ref().unwrap().failed_rules, 1);
    assert_eq!(fs::read(&output)?, b"original");
    assert_eq!(app.get_run_report(&response.run_id)?.status, "failed");
    if let Some(WorkflowPayloadV2::Pipeline { profile, .. }) = response.result {
        app.close_dataset(&profile.dataset_id)?;
    } else {
        panic!("failed report must retain profile");
    }
    let mut config = config;
    config.quality.as_mut().unwrap().mode = crate::engine::pipeline::QualityGateMode::Report;
    let response = run(&app, WorkflowV2::Pipeline { config }, 2)?;
    assert!(!response.failed, "{:?}", response.run.error);
    assert_eq!(crate::core::loader::load_data(&output, None)?.height(), 3);
    Ok(())
}

#[test]
fn quality_aggregates_are_global_and_preserve_null_policy() -> Result<()> {
    let ctx = context(1)?;
    let df = df!("id"=>[Some(1i64),None,Some(2),Some(1),None],"x"=>[Some(1.0),None,Some(3.0),Some(4.0),None])?;
    let contract: Contract = serde_yaml::from_str(
        "rules:\n - {type: unique, column: id}\n - {type: row_count, min: 5, max: 5}\n - {type: null_ratio_max, column: x, value: 0.2}\n - {type: min_value, column: x, value: 2}\n",
    )?;
    let eager = QualityEngine::verify_contract(&df, &contract)?;
    let batched = QualityEngine::verify_lazy(df.lazy(), &contract, &ctx)?;
    assert_eq!(
        serde_json::to_value(eager)?.get("failed_rules"),
        serde_json::to_value(&batched)?.get("failed_rules")
    );
    assert_eq!(
        batched
            .results
            .iter()
            .map(|r| r.violation_count)
            .collect::<Vec<_>>(),
        vec![2, 0, 2, 1]
    );
    Ok(())
}

#[test]
fn incremental_json_preserves_late_columns_and_column_shapes() -> Result<()> {
    let ctx = context(1)?;
    for (name, data) in [
        (
            "rows.json",
            r#"[{"a":1},{"a":2,"late":true},{"a":"three","late":null}]"#,
        ),
        (
            "columns.json",
            r#"{"a":[1,2,null],"b":["x",true,{"nested":1}]}"#,
        ),
    ] {
        let path = ctx.workspace.path.join(name);
        fs::write(&path, data)?;
        let expected = crate::core::loader::load_json(&path)?;
        let actual = source::prepare(&path, &ctx)?.collect()?;
        assert!(
            actual.equals_missing(&expected),
            "{actual:?} != {expected:?}"
        );
    }
    let bad = ctx.workspace.path.join("bad.json");
    fs::write(&bad, r#"{"a":[1,2],"b":[1]}"#)?;
    assert!(source::prepare(&bad, &ctx).is_err());
    Ok(())
}

#[test]
fn batch_conversion_never_truncates_or_overwrites_partitions() -> Result<()> {
    let ctx = context(2)?;
    let input = ctx.workspace.path.join("in.csv");
    fs::write(&input, "id,region\n1,a\n2,b\n3,a\n4,b\n5,a\n")?;
    let app = CassandraApp::default();
    let output = ctx.workspace.path.join("partitioned");
    let response = run(
        &app,
        WorkflowV2::Conversion {
            request: ConvertRequest {
                input,
                output: output.clone(),
                target: "parquet".into(),
                compression: "zstd".into(),
                partition_by: vec!["region".into()],
            },
        },
        2,
    )?;
    assert!(!response.failed, "{:?}", response.run.error);
    let mut files = vec![];
    fn walk(p: &Path, out: &mut Vec<PathBuf>) -> Result<()> {
        for e in fs::read_dir(p)? {
            let p = e?.path();
            if p.is_dir() {
                walk(&p, out)?;
            } else {
                out.push(p);
            }
        }
        Ok(())
    }
    walk(&output, &mut files)?;
    let mut rows = 0;
    for p in files {
        rows += crate::core::loader::load_data(&p, None)?.height();
    }
    assert_eq!(rows, 5);
    assert!(output.join("region=a").is_dir());
    assert!(output.join("region=b").is_dir());
    Ok(())
}

#[test]
fn cancellation_source_changes_and_invalid_options_are_typed() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let p = root.path.join("in.csv");
    fs::write(&p, "id\n1\n")?;
    let before = SourceFingerprint::read(&p)?;
    fs::write(&p, "id\n1\n2\n")?;
    assert!(
        before
            .verify()
            .unwrap_err()
            .downcast_ref::<ExecutionError>()
            .is_some()
    );
    let ctx = context(1)?;
    ctx.cancel.store(true, Ordering::Relaxed);
    assert!(
        ctx.check()
            .unwrap_err()
            .downcast_ref::<ExecutionError>()
            .is_some()
    );
    assert!(
        ExecutionOptions {
            batch_rows: 0,
            ..Default::default()
        }
        .validate()
        .is_err()
    );
    let publication = storage::Publication::new(&p)?;
    fs::write(&publication.staging, "new")?;
    assert!(publication.publish(&ctx).is_err());
    assert_eq!(fs::read_to_string(&p)?, "id\n1\n2\n");
    Ok(())
}

#[test]
fn incremental_xlsx_matches_existing_reader() -> Result<()> {
    use std::io::Write;
    let ctx = context(1)?;
    let path = ctx.workspace.path.join("book.xlsx");
    let mut zip = ::zip::ZipWriter::new(fs::File::create(&path)?);
    let files = [
        (
            "[Content_Types].xml",
            r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>"#,
        ),
        (
            "xl/workbook.xml",
            r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="First" sheetId="1" r:id="rId1"/></sheets></workbook>"#,
        ),
        (
            "xl/_rels/workbook.xml.rels",
            r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#,
        ),
        (
            "xl/worksheets/sheet1.xml",
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:C4"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>zid</t></is></c><c r="B1" t="s"><v>0</v></c><c r="C1" t="inlineStr"><is><t>date</t></is></c></row><row r="2"><c r="A2"><v>1</v></c><c r="B2" t="s"><v>1</v></c><c r="C2" s="1"><v>45292</v></c></row><row r="3"><c r="B3"><v>1</v></c><c r="C3" s="1"><f>DATE(2024,1,2)</f><v>45293</v></c></row><row r="4"><c r="A4"><v>3</v></c><c r="B4" t="inlineStr"><is><t>three</t></is></c></row></sheetData></worksheet>"#,
        ),
        (
            "xl/styles.xml",
            r#"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>"#,
        ),
        (
            "xl/sharedStrings.xml",
            r#"<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>name</t></si><si><t>one</t></si></sst>"#,
        ),
    ];
    for (name, content) in files {
        zip.start_file(name, ::zip::write::SimpleFileOptions::default())?;
        zip.write_all(content.as_bytes())?;
    }
    zip.finish()?;
    let expected = crate::core::loader::load_excel(&path)?;
    let actual = source::prepare(&path, &ctx)?.collect()?;
    assert!(
        actual.equals_missing(&expected),
        "{actual:?} != {expected:?}"
    );
    let macro_path = ctx.workspace.path.join("book.xlsm");
    fs::copy(&path, &macro_path)?;
    assert!(
        source::prepare(&macro_path, &ctx)?
            .collect()?
            .equals_missing(&expected)
    );
    let mut restricted = ctx.clone();
    restricted.limits.memory_bytes = 1;
    let error = source::prepare(&path, &restricted)
        .err()
        .expect("shared strings must respect the memory budget");
    assert!(matches!(
        error.downcast_ref::<ExecutionError>(),
        Some(ExecutionError::ResourceLimit(_))
    ));
    Ok(())
}

#[test]
fn sql_rejects_unbounded_expression_before_output() -> Result<()> {
    let ctx = context(1)?;
    let path = ctx.workspace.path.join("input.csv");
    fs::write(&path, "id\n1\n2\n3\n")?;
    let output = ctx.workspace.path.join("out.csv");
    fs::write(&output, "original")?;
    let response = run(
        &CassandraApp::default(),
        WorkflowV2::Query {
            request: crate::app::QueryRequest {
                query: "SELECT MEDIAN(id) FROM data".into(),
                tables: vec![crate::app::SqlTableInput {
                    name: "data".into(),
                    path,
                    read_options: None,
                }],
                output_path: Some(output.clone()),
            },
        },
        1,
    )?;
    assert!(response.failed);
    assert_eq!(response.run.error.unwrap().code, "unsupported_execution");
    assert_eq!(fs::read_to_string(output)?, "original");
    let data = df!("id"=>[1i64,2,3])?.lazy();
    assert!(
        preflight::validate_sql_plan(&data.clone().select([col("id").is_sorted(None, None)]))
            .is_err()
    );
    let cross = data.clone().join(
        data,
        Vec::<Expr>::new(),
        Vec::<Expr>::new(),
        JoinArgs::new(JoinType::Cross),
    );
    assert!(preflight::validate_sql_plan(&cross).is_err());
    Ok(())
}

#[test]
fn sampling_reproducible_across_batch_sizes() -> Result<()> {
    let df = df!("id"=>(0..50_123i64).collect::<Vec<_>>())?;
    let app = CassandraApp::default();
    let empty = crate::app::DataPreview {
        dataset_id: "sample".into(),
        row_count: 0,
        column_names: vec![],
        rows: vec![],
        offset: 0,
        total_rows: df.height(),
        total_columns: 1,
    };
    let (a, sa) = profile::profile_with_sample(
        df.clone().lazy(),
        "sample",
        "test",
        empty.clone(),
        &context(137)?,
    )?;
    let (b, sb) =
        profile::profile_with_sample(df.lazy(), "sample", "test", empty, &context(10_000)?)?;
    assert_eq!(a.sampling.sampled_rows, 50_000);
    assert!(sa.equals_missing(&sb));
    assert_eq!(a.exact_columns[0].mean, b.exact_columns[0].mean);
    drop(app);
    Ok(())
}

#[test]
fn auto_threshold_is_decimal_and_row_limits_are_separate() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let path = root.path.join("sparse.csv");
    let file = fs::File::create(&path)?;
    file.set_len(LARGE_FILE_BYTES)?;
    assert_eq!(
        inspect(std::slice::from_ref(&path), &ExecutionOptions::default())?.resolved_mode,
        ExecutionMode::InMemory
    );
    file.set_len(LARGE_FILE_BYTES + 1)?;
    assert_eq!(
        inspect(std::slice::from_ref(&path), &ExecutionOptions::default())?.resolved_mode,
        ExecutionMode::Chunked
    );
    drop(file);
    let path = root.path.join("small.csv");
    fs::write(&path, "id\n1\n2\n3\n")?;
    let mut ctx = context(1)?;
    ctx.options.row_limit = Some(2);
    assert_eq!(source::prepare(&path, &ctx)?.collect()?.height(), 2);
    Ok(())
}

#[test]
fn sql_exports_csv_ipc_and_preserves_empty_headers() -> Result<()> {
    let ctx = context(1)?;
    let input = ctx.workspace.path.join("data.csv");
    fs::write(&input, "region,amount\na,2\nb,3\na,4\n")?;
    for ext in ["csv", "ipc"] {
        let output = ctx.workspace.path.join(format!("out.{ext}"));
        let response=run(&CassandraApp::default(),WorkflowV2::Query{request:crate::app::QueryRequest{query:"SELECT region, SUM(amount) AS total FROM data GROUP BY region ORDER BY region".into(),tables:vec![crate::app::SqlTableInput{name:"data".into(),path:input.clone(),
read_options: None,
}],output_path:Some(output.clone())}},1)?;
        assert!(!response.failed, "{:?}", response.run.error);
        let result = crate::core::loader::load_data(&output, None)?;
        assert_eq!(result.height(), 2);
        assert_eq!(result.column("total")?.i64()?.get(0), Some(6));
    }
    let output = ctx.workspace.path.join("empty.csv");
    storage::export(
        source::prepare(&input, &ctx)?.filter(lit(false)),
        &output,
        "csv",
        "snappy",
        &[],
        &ctx,
    )?;
    assert_eq!(fs::read_to_string(output)?.trim(), "region,amount");
    Ok(())
}

#[test]
fn failed_publication_restores_directories_and_cleanup_is_owned() -> Result<()> {
    let ctx = context(1)?;
    let destination = ctx.workspace.path.join("output");
    fs::create_dir(&destination)?;
    fs::write(destination.join("original"), "preserved")?;
    assert!(storage::Publication::new(&destination).is_err());
    let publication = storage::Publication::directory(&destination)?;
    assert!(publication.publish(&ctx).is_err());
    assert_eq!(
        fs::read_to_string(destination.join("original"))?,
        "preserved"
    );
    assert!(storage::reject_directory_overlap(&ctx.workspace.path, &destination).is_err());
    assert!(
        storage::reject_output_containing_sources(&destination, &[destination.join("original")])
            .is_err()
    );
    let child = storage::Workspace::new(Some(&ctx.workspace.path))?;
    let owned = child.path.clone();
    fs::write(child.file("data"), "x")?;
    drop(child);
    assert!(!owned.exists());
    assert!(destination.exists());
    let small = ExecutionContext {
        limits: RuntimeLimits {
            memory_bytes: 1,
            temp_bytes: 1,
            max_jobs: 1,
            max_queued_jobs: 1,
        },
        ..ctx.clone()
    };
    assert!(
        small
            .check()
            .unwrap_err()
            .downcast_ref::<ExecutionError>()
            .is_some()
    );
    Ok(())
}

#[test]
fn incremental_xlsb_shared_strings_and_cached_values_match_eager() -> Result<()> {
    use std::io::Write;
    fn varint(mut n: u32) -> Vec<u8> {
        let mut out = vec![];
        loop {
            let b = (n & 127) as u8;
            n >>= 7;
            out.push(if n == 0 { b } else { b | 128 });
            if n == 0 {
                return out;
            }
        }
    }
    fn record(kind: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = varint(kind);
        out.extend(varint(payload.len() as u32));
        out.extend(payload);
        out
    }
    fn wide(text: &str) -> Vec<u8> {
        let values = text.encode_utf16().collect::<Vec<_>>();
        let mut out = (values.len() as u32).to_le_bytes().to_vec();
        for v in values {
            out.extend(v.to_le_bytes());
        }
        out
    }
    fn cell(column: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = column.to_le_bytes().to_vec();
        out.extend(0u32.to_le_bytes());
        out.extend(payload);
        out
    }
    // Minimal BIFF12 package: bundle sheet, dimensions, row headers and cells.
    let ctx = context(1)?;
    let path = ctx.workspace.path.join("book.xlsb");
    let mut zip = ::zip::ZipWriter::new(fs::File::create(&path)?);
    let mut bundle = 0u32.to_le_bytes().to_vec();
    bundle.extend(1u32.to_le_bytes());
    bundle.extend(wide("rId1"));
    bundle.extend(wide("First"));
    let workbook = [record(0x9c, &bundle), record(0x90, &[]), record(0x84, &[])].concat();
    let mut dimensions = vec![];
    for n in [0u32, 3, 0, 1] {
        dimensions.extend(n.to_le_bytes());
    }
    let sheet = [
        record(0x94, &dimensions),
        record(0x91, &[]),
        record(0, &0u32.to_le_bytes()),
        record(7, &cell(0, &0u32.to_le_bytes())),
        record(7, &cell(1, &1u32.to_le_bytes())),
        record(0, &1u32.to_le_bytes()),
        record(5, &cell(0, &1f64.to_le_bytes())),
        record(7, &cell(1, &2u32.to_le_bytes())),
        record(0, &3u32.to_le_bytes()),
        record(9, &cell(0, &3f64.to_le_bytes())),
        record(8, &cell(1, &wide("three"))),
        record(0x92, &[]),
    ]
    .concat();
    let mut strings = record(0x9f, &[3u32.to_le_bytes(), 3u32.to_le_bytes()].concat());
    for text in ["id", "name", "one"] {
        let mut payload = vec![0];
        payload.extend(wide(text));
        strings.extend(record(0x13, &payload));
    }
    strings.extend(record(0xa0, &[]));
    for(name,bytes)in [("xl/workbook.bin",workbook),("xl/sharedStrings.bin",strings),("xl/worksheets/sheet1.bin",sheet),("xl/_rels/workbook.bin.rels",br#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.bin" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet"/></Relationships>"#.to_vec())]{zip.start_file(name,::zip::write::SimpleFileOptions::default())?;zip.write_all(&bytes)?;}
    zip.finish()?;
    let expected = crate::core::loader::load_excel(&path)?;
    let actual = source::prepare(&path, &ctx)?.collect()?;
    assert_eq!(actual.height(), 3);
    assert!(
        actual.equals_missing(&expected),
        "{actual:?} != {expected:?}"
    );
    Ok(())
}

#[test]
fn global_mode_mean_and_full_join_match_complete_data() -> Result<()> {
    use crate::engine::pipeline::*;
    let ctx = context(1)?;
    let left = ctx.workspace.path.join("left.csv");
    let right = ctx.workspace.path.join("right.csv");
    fs::write(&left, "id,x,label\n1,2,a\n2,,b\n2,4,b\n3,,a\n")?;
    fs::write(&right, "id,y\n2,yes\n2,again\n4,other\n")?;
    for how in [
        PipelineJoinType::Inner,
        PipelineJoinType::Left,
        PipelineJoinType::Full,
    ] {
        let config = PipelineConfig {
            name: "global".into(),
            sources: vec![
                PipelineSource {
                    name: "left".into(),
                    path: left.clone(),
                    read_options: None,
                },
                PipelineSource {
                    name: "right".into(),
                    path: right.clone(),
                    read_options: None,
                },
            ],
            joins: vec![PipelineJoin {
                left: "left".into(),
                right: "right".into(),
                on: vec!["id".into()],
                how,
            }],
            transformations: vec![PipelineOp::Impute {
                column: "x".into(),
                strategy: "mean".into(),
                value: None,
            }],
            sink: PipelineSink {
                path: ctx.workspace.file("parquet"),
                compression: "zstd".into(),
                partition_by: vec![],
            },
            quality: None,
            outputs: Vec::new(),
        };
        let expected =
            PipelineEngine::execute(&config)?.sort(["id", "x", "y"], Default::default())?;
        let actual = crate::engine::pipeline::chunked::execute(&config, &ctx)?
            .collect_with_engine(Engine::Streaming)?
            .unwrap_single()
            .sort(["id", "x", "y"], Default::default())?;
        assert!(
            actual.equals_missing(&expected),
            "{actual:?} != {expected:?}"
        );
    }
    let data = df!("label"=>[Some("b"),Some("a"),None,Some("a"),Some("b")])?;
    assert_eq!(
        external::mode(
            data.lazy().filter(col("label").is_not_null()),
            "label",
            &ctx
        )?
        .unwrap()
        .to_string(),
        "\"b\""
    );
    Ok(())
}

#[test]
fn bounded_csv_schema_preserves_quoted_records_and_late_types() -> Result<()> {
    let ctx = context(3)?;
    let path = ctx.workspace.path.join("quoted.csv");
    fs::write(
        &path,
        "id,value,text\n1,,\"line one\nline two\"\n2,10,\"a,comma\"\n3,1.5,\"escaped \"\"quote\"\"\"\n4,true,last\n",
    )?;
    let expected = crate::core::loader::load_data(&path, None)?;
    let actual = source::prepare(&path, &ctx)?.collect()?;
    assert!(
        actual.equals_missing(&expected),
        "{actual:?} != {expected:?}"
    );
    let path = ctx.workspace.path.join("late.csv");
    let mut text = String::from("id,value\n");
    for i in 0..65_536 {
        text.push_str(&format!("{i},\n"));
    }
    text.push_str("65536,2.5\n");
    fs::write(&path, text)?;
    let inferred = super::csv_schema::infer(&path, b',', &ctx)?;
    assert_eq!(inferred.get("value"), Some(&DataType::Float64));
    Ok(())
}

#[test]
fn ndjson_uses_a_complete_schema_before_scanning_batches() -> Result<()> {
    let ctx = context(7)?;
    let input = ctx.workspace.path.join("late.jsonl");
    let mut text = String::new();
    for i in 0..1001 {
        text.push_str(&format!("{{\"id\":{i}}}\n"));
    }
    text.push_str("{\"id\":1001,\"late\":\"present\"}\n");
    fs::write(&input, text)?;
    let actual = source::prepare(&input, &ctx)?.collect()?;
    assert_eq!(actual.height(), 1002);
    assert_eq!(actual.column("late")?.null_count(), 1001);
    assert_eq!(actual.column("late")?.str()?.get(1001), Some("present"));
    Ok(())
}

#[test]
fn batch_cancellation_and_temp_budget_fail_before_publication() -> Result<()> {
    let ctx = context(7)?;
    let stop = ctx.cancel.clone();
    let error = fold_batches(
        df!("id"=>(0..100i64).collect::<Vec<_>>())?.lazy(),
        &ctx,
        0u64,
        move |n, df| {
            *n += df.height() as u64;
            stop.store(true, Ordering::Relaxed);
            Ok(())
        },
    )
    .unwrap_err();
    assert!(matches!(
        error.downcast_ref::<ExecutionError>(),
        Some(ExecutionError::Cancelled)
    ));
    let mut ctx = context(7)?;
    ctx.limits.temp_bytes = 1;
    let path = ctx.workspace.file("parquet");
    let error = storage::parquet(df!("id"=>[1i64,2,3])?.lazy(), &path, "zstd", &ctx).unwrap_err();
    assert!(matches!(
        error.downcast_ref::<ExecutionError>(),
        Some(ExecutionError::ResourceLimit(_))
    ));
    Ok(())
}

#[test]
fn external_merge_tiers_keep_exact_counts_and_quantiles() -> Result<()> {
    let ctx = context(1)?;
    let data = df!("id"=>(0..137i64).map(|i|i%17).collect::<Vec<_>>())?;
    assert_eq!(
        external::unique_count(data.clone().lazy(), &["id".into()], &ctx)?,
        17
    );
    let result = external::deduplicate(data.lazy(), &["id".into()], &ctx)?.collect()?;
    assert_eq!(
        result
            .column("id")?
            .i64()?
            .iter()
            .flatten()
            .collect::<Vec<_>>(),
        (0..17).collect::<Vec<_>>()
    );
    let quantiles = external::numeric_quantiles(
        df!("x"=>(0..137i64).rev().collect::<Vec<_>>())?.lazy(),
        "x",
        &[0.0, 0.5, 1.0],
        &ctx,
    )?;
    assert_eq!(quantiles, vec![Some(0.0), Some(68.0), Some(136.0)]);
    assert!(ctx.workspace.external_runs.load(Ordering::Relaxed) > 32);
    Ok(())
}

#[test]
fn json_normalization_retains_typed_resource_failures() -> Result<()> {
    let root = storage::Workspace::new(None)?;
    let input = root.path.join("rows.json");
    fs::write(&input, r#"[{"id":1},{"id":2}]"#)?;
    let mut ctx = context(1)?;
    ctx.limits.temp_bytes = 1;
    let error = source::prepare(&input, &ctx)
        .err()
        .expect("temporary budget should reject JSON normalization");
    assert!(matches!(
        error.downcast_ref::<ExecutionError>(),
        Some(ExecutionError::ResourceLimit(_))
    ));
    Ok(())
}

#[test]
fn legacy_conversion_cancellation_preserves_the_existing_output() -> Result<()> {
    let ctx = context(2)?;
    let input = ctx.workspace.path.join("input.csv");
    let output = ctx.workspace.path.join("output.parquet");
    fs::write(&input, "id\n1\n2\n")?;
    fs::write(&output, "previous output")?;
    let calls = std::sync::atomic::AtomicUsize::new(0);
    let error = CassandraApp::default()
        .convert_with_cancel(
            &crate::app::ConvertRequest {
                input,
                output: output.clone(),
                target: "parquet".into(),
                compression: "zstd".into(),
                partition_by: vec![],
            },
            || calls.fetch_add(1, Ordering::Relaxed) > 0,
        )
        .unwrap_err();
    assert!(matches!(
        error.downcast_ref::<ExecutionError>(),
        Some(ExecutionError::Cancelled)
    ));
    assert_eq!(fs::read_to_string(output)?, "previous output");
    Ok(())
}

#[test]
fn external_sort_exceeds_its_memory_budget_using_disk() -> Result<()> {
    let mut ctx = context(65_536)?;
    ctx.limits.memory_bytes = 256 * 1024;
    let mut sorter = external::Sorter::new(&ctx);
    for i in 0..8000u64 {
        sorter.push(
            format!("{:04}-{}", i % 997, "x".repeat(120)).into_bytes(),
            i,
        )?;
    }
    let output = sorter.finish()?;
    let mut reader = external::SortedReader::open(&output)?;
    let mut previous: Option<external::Record> = None;
    let mut rows = 0;
    let mut distinct = 0;
    while let Some(row) = reader.next_record()? {
        if let Some(ref previous) = previous {
            assert!(previous <= &row);
        }
        if previous.as_ref().is_none_or(|p| p.key != row.key) {
            distinct += 1;
        }
        previous = Some(row);
        rows += 1;
    }
    assert_eq!(rows, 8000);
    assert_eq!(distinct, 997);
    assert!(ctx.workspace.external_runs.load(Ordering::Relaxed) > 32);
    assert!(ctx.workspace.external_sort_bytes.load(Ordering::Relaxed) > ctx.limits.memory_bytes);
    Ok(())
}
