// Exercise the actual CLI producer against the same decoders used by React.
// Run after cargo build/test; Node >=24 supports stripping these TS-only types.
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isComparison, isWorkflowResponse } from "../apps/desktop/src/shared/native/decode.ts";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const target = join(root, "target");
mkdirSync(target, { recursive: true });
const fixture = mkdtempSync(join(target, "wire-check-"));
const binary = process.argv[2] || join(target, "debug", `cassandra${process.platform === "win32" ? ".exe" : ""}`);
const run = (args) => {
  const output = spawnSync(binary, args, {
    cwd: fixture,
    env: { ...process.env, TEMP: fixture, TMP: fixture, POLARS_MAX_THREADS: "2" },
    encoding: "utf8",
  });
  if (output.error) throw output.error;
  if (output.status !== 0) throw new Error(output.stderr || output.stdout);
  const start = output.stdout.indexOf("{");
  if (start < 0) throw new Error("CLI returned no JSON");
  return JSON.parse(output.stdout.slice(start));
};
try {
  writeFileSync(join(fixture, "before.csv"), "id;amount\n1;10\n2;\n3;30\n");
  writeFileSync(join(fixture, "after.csv"), "id;amount\n1;12\n2;20\n3;32\n");
  const profile = run(["eda", "before.csv", "--separator", ";", "--execution-mode", "chunked"]);
  if (!isWorkflowResponse(profile) || profile.failed || profile.result?.kind !== "profile" || profile.result.profile.row_count !== 3)
    throw new Error("Real profile failed the frontend decoder or row-count assertion");
  const comparison = run(["compare", "before.csv", "after.csv", "--separator", ";", "--execution-mode", "chunked", "--output", "comparison.json"]);
  if (!isComparison(comparison) || comparison.left_rows !== 3 || comparison.right_rows !== 3)
    throw new Error("Real comparison failed the frontend decoder or row-count assertion");
  if (!isComparison(JSON.parse(readFileSync(join(fixture, "comparison.json"), "utf8"))))
    throw new Error("Saved comparison failed decoding");
  const inspected = run(["compare", "before.csv", "after.csv", "--inspect-execution"]);
  if (inspected.comparison !== "hybrid" || !inspected.left || !inspected.right)
    throw new Error("Comparison preflight did not return two plans");
  console.log("Real CLI profile, comparison, export and preflight matched the frontend contracts.");
} finally {
  // mkdtemp creates only this owned directory under the verified target parent.
  if (resolve(fixture).startsWith(`${resolve(target)}${process.platform === "win32" ? "\\" : "/"}`))
    rmSync(fixture, { recursive: true, force: true });
}
