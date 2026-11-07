import type {
  Contract,
  QualityReport,
  Rule,
  SourceReadOptions,
} from "../../shared/native/types";

export type QualityValidationInput = {
  dataPath: string;
  path: string;
  contract: Contract;
  strict: boolean;
  readOptions: SourceReadOptions;
  rowLimit: number | null;
};
export type QualityRun = QualityValidationInput & {
  report: QualityReport;
  runId: string;
  contextKnown?: boolean;
};
export type QualityColumn =
  { kind: "all" } | { kind: "dataset" } | { kind: "column"; name: string };
export const ruleTypes: { type: Rule["type"]; label: string }[] = [
  { type: "not_null", label: "Value is present" },
  { type: "unique", label: "Values are unique" },
  { type: "min_value", label: "Minimum value" },
  { type: "max_value", label: "Maximum value" },
  { type: "regex", label: "Matches a pattern" },
  { type: "allowed_set", label: "Allowed values" },
  { type: "row_count", label: "Row count bounds" },
  { type: "null_ratio_max", label: "Maximum missing ratio" },
];
export const ruleLabel = (type: string) =>
  ruleTypes.find((rule) => rule.type === type)?.label ?? type;
export const qualityFileName = (path: string) =>
  path.split(/[\\/]/).pop() || path;
export const qualitySignature = (input: Omit<QualityValidationInput, "path">) =>
  JSON.stringify([
    input.dataPath,
    input.contract,
    input.strict,
    input.readOptions,
    input.rowLimit,
  ]);
export function defaultQualityRule(type: string, column: string): Rule {
  switch (type) {
    case "not_null":
    case "unique":
      return { type, column };
    case "min_value":
    case "max_value":
    case "null_ratio_max":
      return { type, column, value: type === "null_ratio_max" ? 0.05 : 0 };
    case "regex":
      return { type, column, pattern: ".*" };
    case "allowed_set":
      return { type, column, values: [] };
    default:
      return { type: "row_count", min: 1, max: null };
  }
}
export function ruleDescription(rule: Rule): string {
  switch (rule.type) {
    case "not_null":
      return `${rule.column || "Column"} must contain a value.`;
    case "unique":
      return `${rule.column || "Column"} values must be unique.`;
    case "min_value":
      return `${rule.column || "Column"} must be at least ${rule.value}.`;
    case "max_value":
      return `${rule.column || "Column"} must be at most ${rule.value}.`;
    case "null_ratio_max":
      return `${rule.column || "Column"} may have up to ${(rule.value * 100).toLocaleString()}% missing values.`;
    case "regex":
      return `${rule.column || "Column"} must match ${rule.pattern}.`;
    case "allowed_set":
      return `${rule.column || "Column"}: ${rule.values.length} allowed values.`;
    case "row_count":
      return `Rows: ${rule.min ?? 0} to ${rule.max ?? "no upper bound"}.`;
  }
}
export function contractIssues(contract: Contract): string[] {
  const issues: string[] = [];
  if (!contract.rules.length && !Object.keys(contract.schema).length)
    issues.push("Add a check or an expected column before validating.");
  Object.entries(contract.schema).forEach(([name, type]) => {
    if (!name.trim() || !type.trim())
      issues.push("Expected columns need a name and a type.");
  });
  contract.rules.forEach((rule, index) => {
    let message = "";
    if ("column" in rule && !rule.column.trim()) message = "Choose a column";
    else if ("value" in rule && !Number.isFinite(rule.value))
      message = "Enter a finite value";
    else if (
      rule.type === "null_ratio_max" &&
      (rule.value < 0 || rule.value > 1)
    )
      message = "Use a missing ratio between 0 and 1";
    else if (rule.type === "regex" && !rule.pattern.trim())
      message = "Enter a pattern";
    else if (
      rule.type === "row_count" &&
      ([rule.min, rule.max].some(
        (value) => value != null && (!Number.isSafeInteger(value) || value < 0),
      ) ||
        (rule.min != null && rule.max != null && rule.min > rule.max))
    )
      message = "Use ordered, non-negative whole row bounds";
    if (message) issues.push(`${message} in check ${index + 1}.`);
  });
  return issues;
}
export function resultForRule(
  contract: Contract,
  index: number,
  run: QualityRun | null,
) {
  if (
    !run ||
    run.contextKnown === false ||
    JSON.stringify(contract.rules[index]) !==
      JSON.stringify(run.contract.rules[index])
  )
    return undefined;
  return run.report.results[index];
}
