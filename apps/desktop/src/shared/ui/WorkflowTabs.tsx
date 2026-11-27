import { useId, useState, type ReactNode } from "react";
import "./workflow.css";

export function WorkflowTabs({
  label,
  tabs,
  selectedTab,
  onTabChange,
}: {
  label: string;
  tabs: { name: string; content: ReactNode; unmount?: boolean }[];
  selectedTab?: string;
  onTabChange?: (name: string) => void;
}) {
  const id = useId();
  const [selected, setSelected] = useState(tabs[0].name);
  const index = Math.max(
    0,
    tabs.findIndex((tab) => tab.name === (selectedTab ?? selected)),
  );
  const selectTab = (name: string) => {
    setSelected(name);
    onTabChange?.(name);
  };
  return (
    <div className="workflow-tabs">
      <div
        className="workflow-tablist"
        role="tablist"
        aria-label={label}
        onKeyDown={(event) => {
          const next = {
            ArrowLeft: (index + tabs.length - 1) % tabs.length,
            ArrowRight: (index + 1) % tabs.length,
            Home: 0,
            End: tabs.length - 1,
          }[event.key];
          if (next === undefined) return;
          event.preventDefault();
          selectTab(tabs[next].name);
          document.getElementById(`${id}-tab-${next}`)?.focus();
        }}
      >
        {tabs.map(({ name }, i) => (
          <button
            key={name}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-controls={`${id}-panel-${i}`}
            aria-selected={i === index}
            tabIndex={i === index ? 0 : -1}
            onClick={() => selectTab(name)}
          >
            {name}
          </button>
        ))}
      </div>
      {tabs.map(({ name, content, unmount }, i) => (
        <section
          key={name}
          role="tabpanel"
          aria-labelledby={`${id}-tab-${i}`}
          id={`${id}-panel-${i}`}
          hidden={i !== index}
          className="workflow-tab-panel"
        >
          {(!unmount || i === index) && content}
        </section>
      ))}
    </div>
  );
}
