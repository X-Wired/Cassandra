import { useEffect, useId, useRef } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import type { MlDiagnostic, MlPlotData } from "../../shared/native/mlTypes";
import { WorkflowTabs } from "../../shared/ui/WorkflowTabs";
import { MlPlots } from "./MlPlots";
import { MlFeaturePlots, MlImportancePlot } from "./MlFeaturePlots";

export function MlPlotsDialog({
  name,
  diagnostic,
  plots,
  testRows,
  trigger,
  onClose,
}: {
  name: string;
  diagnostic: MlDiagnostic;
  plots?: MlPlotData | null;
  testRows: number;
  trigger: HTMLButtonElement;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const titleId = useId(),
    helpId = useId();

  useEffect(() => {
    const siblings = Array.from(document.body.children).filter(
      (node): node is HTMLElement =>
        node instanceof HTMLElement && !node.contains(panel.current),
    );
    const previous = siblings.map((node) => Boolean(node.inert));
    siblings.forEach((node) => {
      node.inert = true;
    });
    close.current?.focus();
    return () => {
      siblings.forEach((node, index) => {
        node.inert = previous[index];
      });
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, [trigger]);

  return createPortal(
    <div
      className="ml-plots-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
        if (event.key !== "Tab") return;
        const controls = Array.from(
          panel.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled):not([tabindex='-1']),select:not(:disabled),[tabindex='0']",
          ) ?? [],
        );
        const first = controls[0],
          last = controls[controls.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first?.focus();
        }
      }}
    >
      <div
        ref={panel}
        className="ml-plots-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={helpId}
      >
        <header>
          <div>
            <h2 id={titleId}>{name} · Plots</h2>
            <p id={helpId}>
              Saved evaluation results · {testRows.toLocaleString()} test rows
            </p>
          </div>
          <button
            ref={close}
            type="button"
            className="button secondary small"
            aria-label="Close plots"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </header>
        <div className="ml-plots-tabs">
          <WorkflowTabs
            label="Plot views"
            tabs={[
              {
                name: plots ? "Scatter plots" : "Diagnostics",
                unmount: true,
                content: plots ? (
                  <div className="ml-plots-body">
                    <MlFeaturePlots
                      data={plots}
                      diagnostic={diagnostic}
                      testRows={testRows}
                    />
                  </div>
                ) : (
                  <div className="ml-plots-body">
                    <MlPlots value={diagnostic} testRows={testRows} />
                  </div>
                ),
              },
              {
                name: plots ? "Diagnostics" : "Scatter plots",
                unmount: true,
                content: plots ? (
                  <div className="ml-plots-body">
                    <MlPlots value={diagnostic} testRows={testRows} />
                  </div>
                ) : (
                  <p className="ml-muted">
                    Additional scatter plots were not saved in this run. Train a
                    new run to generate them.
                  </p>
                ),
              },
              ...(plots?.importance
                ? [
                    {
                      name: "Importance",
                      unmount: true,
                      content: (
                        <div className="ml-plots-body">
                          <MlImportancePlot value={plots.importance} />
                        </div>
                      ),
                    },
                  ]
                : []),
            ]}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
}
