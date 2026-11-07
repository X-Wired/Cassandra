import { useState, type ReactNode } from "react";
import type {
  PipelineOutputResult,
  QualityReport,
} from "../../shared/native/types";
import { WorkflowTable } from "../../shared/ui/WorkflowPaging";

export function PipelineOutputResults({
  outputs,
}: {
  outputs: PipelineOutputResult[];
}) {
  return outputs.length ? (
    <WorkflowTable
      label="Pipeline outputs"
      headings={["Output", "Rows", "Publication", "Quality", "Destination"]}
      rows={outputs.map((output) => [
        output.name,
        output.rows.toLocaleString(),
        output.published ? "Published" : "Not published",
        output.quality
          ? output.quality.all_passed
            ? "Passed"
            : "Failed"
          : "Not checked",
        output.output_path,
      ])}
    />
  ) : (
    <p>Run the pipeline to see each output and its publication status.</p>
  );
}
export function PipelineOutputQuality({
  outputs,
  fallback,
  renderReport,
}: {
  outputs: PipelineOutputResult[];
  fallback: QualityReport | null;
  renderReport: (report: QualityReport) => ReactNode;
}) {
  const [selection, setSelection] = useState<{
    run: PipelineOutputResult[];
    index: number;
  } | null>(null);
  const index =
    selection?.run === outputs
      ? selection.index
      : Math.max(
          0,
          outputs.findIndex(
            (output) => output.quality && !output.quality.all_passed,
          ),
        );
  const selected = Math.min(index, Math.max(0, outputs.length - 1));
  const report = outputs.length ? outputs[selected].quality : fallback;
  return (
    <>
      {outputs.length > 1 && (
        <label>
          Output quality report
          <select
            value={selected}
            onChange={(event) =>
              setSelection({ run: outputs, index: Number(event.target.value) })
            }
          >
            {outputs.map((output, i) => (
              <option key={i} value={i}>
                {output.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {report ? (
        renderReport(report)
      ) : (
        <p>No quality contract configured for this output.</p>
      )}
    </>
  );
}
