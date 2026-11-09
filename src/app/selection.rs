//! Typed subsets of an owned dataset snapshot, independent of display strings.
use super::*;
use crate::execution::{ExecutionContext, ExecutionOptions, SourceFingerprint, storage};
use std::{collections::HashSet, sync::atomic::AtomicBool};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DatasetSelection {
    pub dataset_id: String,
    /// None without a range selects every row. Indices are zero based, in source order.
    pub rows: Option<Vec<usize>>,
    /// Contiguous zero-based range, end exclusive. Cannot be combined with indices.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub row_range: Option<SelectionRowRange>,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelectionRowRange {
    pub start: usize,
    pub end: usize,
}

// Retain disk ownership while scans/exports run, even if the UI closes the session.
struct Snapshot {
    plan: LazyFrame,
    rows: usize,
    _disk: Option<v2::DiskSession>,
}

/// Keeps the selected snapshot alive while an export waits in the native queue.
pub struct SelectionExport {
    prepared: PreparedSelection,
    output: PathBuf,
}

pub struct PreparedSelection {
    snapshot: Snapshot,
    selection: DatasetSelection,
}

impl PreparedSelection {
    fn plan(&self) -> Result<LazyFrame> {
        let selection = &self.selection;
        let mut plan = self.snapshot.plan.clone();
        let schema = plan.collect_schema()?;
        validate_columns(&selection.columns, &schema)?;
        if let Some(range) = &selection.row_range {
            if selection.rows.is_some()
                || range.end <= range.start
                || range.end > self.snapshot.rows
            {
                bail!("Select a valid row range within the dataset, without individual indices");
            }
            plan = plan.slice(
                i64::try_from(range.start)?,
                IdxSize::try_from(range.end - range.start)?,
            );
        }
        if let Some(mut rows) = selection.rows.clone() {
            if rows.is_empty() || rows.len() > 50_000 {
                bail!("Select 1–50,000 individual rows, or select all rows");
            }
            rows.sort_unstable();
            rows.dedup();
            if rows.last().is_some_and(|row| *row >= self.snapshot.rows) {
                bail!("Selected row is outside the dataset");
            }
            let indices = rows
                .iter()
                .map(|&row| IdxSize::try_from(row))
                .collect::<std::result::Result<Vec<_>, _>>()?;
            let mut row_key = "__cassandra_selection_row".to_owned();
            while schema.contains(&row_key) {
                row_key.push('_');
            }
            plan = plan
                .with_row_index(row_key.clone(), None)
                .filter(col(&row_key).is_in(
                    lit(Series::new("rows".into(), indices)).implode(true),
                    false,
                ));
        }
        Ok(plan.select(selection.columns.iter().map(col).collect::<Vec<_>>()))
    }
}

impl CassandraApp {
    fn selection_snapshot(&self, id: &str) -> Result<Snapshot> {
        let disk = self
            .disk_frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .get(id)
            .cloned();
        if let Some(disk) = disk {
            return Ok(Snapshot {
                plan: crate::core::loader::scan_file(&disk.path, None)?,
                rows: disk.rows,
                _disk: Some(disk),
            });
        }
        let frame = self
            .frames
            .lock()
            .map_err(|_| anyhow!("Dataset store is unavailable"))?
            .get(id)
            .cloned()
            .ok_or_else(|| anyhow!("Dataset session '{id}' was not found"))?;
        Ok(Snapshot {
            rows: frame.height(),
            plan: frame.lazy(),
            _disk: None,
        })
    }

    /// Page any columns, including columns beyond the ordinary preview's cap.
    pub fn selection_preview(
        &self,
        id: &str,
        offset: usize,
        limit: usize,
        columns: &[String],
    ) -> Result<DataPreview> {
        if columns.is_empty() || columns.len() > MAX_PREVIEW_COLUMNS {
            bail!("Choose between 1 and {MAX_PREVIEW_COLUMNS} preview columns");
        }
        let snapshot = self.selection_snapshot(id)?;
        let mut plan = snapshot.plan.clone();
        let schema = plan.collect_schema()?;
        validate_columns(columns, &schema)?;
        let frame = plan
            .select(columns.iter().map(col).collect::<Vec<_>>())
            .slice(
                i64::try_from(offset.min(snapshot.rows))?,
                limit.clamp(1, MAX_PREVIEW_SIZE) as IdxSize,
            )
            .collect_with_engine(Engine::Streaming)?
            .unwrap_single();
        let mut preview = frame_preview(id, &frame, 0, limit)?;
        preview.offset = offset;
        preview.total_rows = snapshot.rows;
        preview.total_columns = schema.len();
        Ok(preview)
    }

    pub fn export_selection(
        &self,
        selection: DatasetSelection,
        output: &Path,
        cancel: Arc<AtomicBool>,
    ) -> Result<sources::SourceMetadata> {
        let prepared = self.prepare_selection_export(selection, output.to_path_buf())?;
        self.export_prepared_selection(prepared, cancel)
    }

    pub fn prepare_selection_export(
        &self,
        selection: DatasetSelection,
        output: PathBuf,
    ) -> Result<SelectionExport> {
        Ok(SelectionExport {
            prepared: self.prepare_selection(selection)?,
            output,
        })
    }

    pub fn prepare_selection(&self, selection: DatasetSelection) -> Result<PreparedSelection> {
        Ok(PreparedSelection {
            snapshot: self.selection_snapshot(&selection.dataset_id)?,
            selection,
        })
    }

    pub fn open_prepared_selection(
        &self,
        prepared: PreparedSelection,
        cancel: Arc<AtomicBool>,
    ) -> Result<crate::execution::profile::DatasetProfileV2> {
        let ctx = ExecutionContext::new(Default::default(), cancel)?;
        let mut created = vec![];
        let result = (|| -> Result<_> {
            let mut profile =
                self.freeze_and_profile(prepared.plan()?, "Current selection", &ctx, &mut created)?;
            let path = self
                .disk_frames
                .lock()
                .map_err(|_| anyhow!("Dataset store unavailable"))?
                .get(&profile.dataset_id)
                .context("Selection session was not retained")?
                .path
                .clone();
            profile.path = path.to_string_lossy().into_owned();
            profile.sample_profile.path = format!("{} [sample only]", profile.path);
            ctx.check()?;
            Ok(profile)
        })();
        if result.is_err() {
            for id in created {
                let _ = self.close_dataset(&id);
            }
        }
        result
    }

    pub fn export_prepared_selection(
        &self,
        prepared: SelectionExport,
        cancel: Arc<AtomicBool>,
    ) -> Result<sources::SourceMetadata> {
        let SelectionExport { prepared, output } = prepared;
        if FileFormat::detect(&output) != Some(FileFormat::Parquet) {
            bail!("Save selected data to a new Parquet file");
        }
        if output.exists() {
            bail!("Choose a new file for selected data; the destination already exists");
        }
        let plan = prepared.plan()?;
        let ctx = ExecutionContext::new(ExecutionOptions::default(), cancel)?;
        ctx.check()?;
        let publication = storage::Publication::new(&output)?;
        let rows = storage::parquet(plan, &publication.staging, "zstd", &ctx)?;
        let mut metadata = self.inspect_source_with_cancel(
            &publication.staging,
            Default::default(),
            ctx.cancel.clone(),
        )?;
        metadata.path = output.to_path_buf();
        metadata.preview.total_rows = usize::try_from(rows)?;
        publication.publish_new(&ctx)?;
        metadata.fingerprint = SourceFingerprint::read(&output)?;
        Ok(metadata)
    }
}

fn validate_columns(columns: &[String], schema: &Schema) -> Result<()> {
    if columns.is_empty() {
        bail!("Select at least one column");
    }
    let mut seen = HashSet::new();
    for name in columns {
        if !schema.contains(name) {
            bail!("Column '{name}' was not found");
        }
        if !seen.insert(name) {
            bail!("Column '{name}' was selected twice");
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::app::v2::{WorkflowPayloadV2, WorkflowRequestV2, WorkflowV2};

    struct Fixture(PathBuf);
    impl Fixture {
        fn new() -> Result<Self> {
            let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("target")
                .join(format!("selection-{}", crate::execution::unique_id()));
            fs::create_dir_all(&path)?;
            Ok(Self(path))
        }
        fn input(&self) -> Result<PathBuf> {
            let path = self.0.join("input.parquet");
            let long = "full value ".repeat(80);
            let mut frame = df!("number" => [Some(1i64), None, Some(3), Some(4)],
                "text" => [Some("null"), None, Some(long.as_str()), Some("last")],
                "__cassandra_selection_row" => [10i64, 20, 30, 40])?;
            SinkEngine::write_parquet(&mut frame, &path)?;
            Ok(path)
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn selection_keeps_typed_full_values_and_source_order_without_overwriting() -> Result<()> {
        let fixture = Fixture::new()?;
        let input = fixture.input()?;
        let app = CassandraApp::default();
        let dataset = app.open_dataset(&input, None)?;
        let output = fixture.0.join("selected.parquet");
        let selection = DatasetSelection {
            dataset_id: dataset.dataset_id.clone(),
            rows: Some(vec![2, 0, 1, 2]),
            row_range: None,
            columns: vec!["text".into(), "number".into()],
        };
        let result = app.export_selection(selection.clone(), &output, Default::default())?;
        assert_eq!(result.preview.total_rows, 3);
        assert_eq!(result.path, output);
        result.fingerprint.verify()?;
        let frame = load_data(&output, None)?;
        assert_eq!(frame.shape(), (3, 2));
        assert_eq!(frame["number"].dtype(), &DataType::Int64);
        assert_eq!(frame["number"].i64()?.get(0), Some(1));
        assert_eq!(frame["number"].i64()?.get(1), None);
        assert_eq!(frame["text"].str()?.get(0), Some("null"));
        assert_eq!(frame["text"].str()?.get(1), None);
        assert_eq!(
            frame["text"].str()?.get(2),
            Some("full value ".repeat(80).as_str())
        );
        let before = fs::read(&output)?;
        assert!(
            app.export_selection(selection.clone(), &output, Default::default())
                .is_err()
        );
        assert_eq!(fs::read(&output)?, before);
        assert!(
            app.export_selection(selection, &input, Default::default())
                .is_err()
        );
        app.close_dataset(&dataset.dataset_id)?;
        assert!(
            app.selection_preview(&dataset.dataset_id, 0, 10, &["text".into()])
                .is_err()
        );
        Ok(())
    }

    #[test]
    fn disk_selection_pages_all_columns_and_uses_the_frozen_session() -> Result<()> {
        let fixture = Fixture::new()?;
        let input = fixture.0.join("wide.csv");
        let names = (0..120)
            .map(|index| format!("c{index}"))
            .collect::<Vec<_>>();
        let values = (0..120).map(|index| index.to_string()).collect::<Vec<_>>();
        fs::write(
            &input,
            format!(
                "{}\n{}\n{}\n",
                names.join(","),
                values.join(","),
                values.join(",")
            ),
        )?;
        let app = CassandraApp::default();
        let response = app.run_workflow_v2(
            WorkflowRequestV2 {
                options: ExecutionOptions {
                    temp_dir: Some(fixture.0.clone()),
                    ..Default::default()
                },
                workflow: WorkflowV2::OpenDataset {
                    path: input.clone(),
                },
            },
            Default::default(),
        )?;
        let Some(WorkflowPayloadV2::Profile { profile }) = response.result else {
            bail!("Expected dataset profile")
        };
        fs::write(&input, "changed\n999\n")?;
        let columns = vec!["c119".into(), "c0".into()];
        let page = app.selection_preview(&profile.dataset_id, 1, 100, &columns)?;
        assert_eq!(page.total_columns, 120);
        assert_eq!(page.rows, vec![vec!["119", "0"]]);
        assert!(
            app.selection_preview(&profile.dataset_id, 2, 100, &columns)?
                .rows
                .is_empty()
        );
        let output = fixture.0.join("all.parquet");
        let prepared = app.prepare_selection_export(
            DatasetSelection {
                dataset_id: profile.dataset_id.clone(),
                rows: None,
                row_range: None,
                columns,
            },
            output.clone(),
        )?;
        app.close_dataset(&profile.dataset_id)?;
        app.export_prepared_selection(prepared, Default::default())?;
        assert_eq!(load_data(&output, None)?.shape(), (2, 2));
        Ok(())
    }

    #[test]
    fn plot_selections_pin_typed_ranges_and_release_their_temporary_source() -> Result<()> {
        let fixture = Fixture::new()?;
        let app = CassandraApp::default();
        let original = app.open_dataset(&fixture.input()?, None)?;
        let prepared = app.prepare_selection(DatasetSelection {
            dataset_id: original.dataset_id.clone(),
            rows: None,
            row_range: Some(SelectionRowRange { start: 1, end: 3 }),
            columns: vec!["number".into(), "text".into()],
        })?;
        app.close_dataset(&original.dataset_id)?;
        let selected = app.open_prepared_selection(prepared, Default::default())?;
        let path = PathBuf::from(&selected.path);
        assert_eq!(selected.row_count, 2);
        let frame = load_data(&path, None)?;
        assert_eq!(frame["number"].i64()?.get(0), None);
        assert_eq!(frame["number"].i64()?.get(1), Some(3));
        app.close_dataset(&selected.dataset_id)?;
        assert!(!path.exists());
        Ok(())
    }

    #[test]
    fn contiguous_ranges_preserve_large_selections_and_legacy_requests() -> Result<()> {
        let fixture = Fixture::new()?;
        let input = fixture.0.join("large.parquet");
        let mut frame = df!("row" => (0..60_005i64).collect::<Vec<_>>())?;
        SinkEngine::write_parquet(&mut frame, &input)?;
        let app = CassandraApp::default();
        let dataset = app.open_dataset(&input, None)?;
        let output = fixture.0.join("range.parquet");
        let legacy: DatasetSelection = serde_json::from_value(
            serde_json::json!({ "dataset_id": dataset.dataset_id, "rows": null, "columns": ["row"] }),
        )?;
        assert!(legacy.row_range.is_none());
        let request = DatasetSelection {
            row_range: Some(SelectionRowRange {
                start: 2,
                end: 60_003,
            }),
            ..legacy
        };
        let result = app.export_selection(request, &output, Default::default())?;
        assert_eq!(result.preview.total_rows, 60_001);
        let selected = load_data(&output, None)?;
        assert_eq!(selected["row"].i64()?.get(0), Some(2));
        assert_eq!(selected["row"].i64()?.get(60_000), Some(60_002));
        Ok(())
    }

    #[test]
    fn invalid_and_cancelled_selections_do_not_publish_files() -> Result<()> {
        let fixture = Fixture::new()?;
        let app = CassandraApp::default();
        let profile = app.open_dataset(&fixture.input()?, None)?;
        let selection = DatasetSelection {
            dataset_id: profile.dataset_id,
            rows: Some(vec![0]),
            row_range: None,
            columns: vec!["number".into()],
        };
        let output = fixture.0.join("output.parquet");
        for invalid in [
            DatasetSelection {
                rows: None,
                row_range: Some(SelectionRowRange { start: 2, end: 2 }),
                ..selection.clone()
            },
            DatasetSelection {
                rows: None,
                row_range: Some(SelectionRowRange { start: 3, end: 1 }),
                ..selection.clone()
            },
            DatasetSelection {
                rows: None,
                row_range: Some(SelectionRowRange { start: 0, end: 5 }),
                ..selection.clone()
            },
            DatasetSelection {
                row_range: Some(SelectionRowRange { start: 0, end: 2 }),
                ..selection.clone()
            },
            DatasetSelection {
                rows: Some(vec![]),
                ..selection.clone()
            },
            DatasetSelection {
                rows: Some(vec![4]),
                ..selection.clone()
            },
            DatasetSelection {
                columns: vec![],
                ..selection.clone()
            },
            DatasetSelection {
                columns: vec!["missing".into()],
                ..selection.clone()
            },
            DatasetSelection {
                columns: vec!["number".into(), "number".into()],
                ..selection.clone()
            },
        ] {
            assert!(
                app.export_selection(invalid, &output, Default::default())
                    .is_err()
            );
            assert!(!output.exists());
        }
        assert!(
            app.export_selection(selection, &output, Arc::new(AtomicBool::new(true)))
                .is_err()
        );
        assert!(!output.exists());
        assert_eq!(fs::read_dir(&fixture.0)?.count(), 1);
        Ok(())
    }
}
