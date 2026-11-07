"""Opt-in real-file backend benchmark; no third-party Python packages required.

Build Cassandra first. Results include actual input sizes, row counts, Windows
peak working set, wall time and external-sort disk evidence from RunReport.
"""
from __future__ import annotations
import argparse
import ctypes
import json
import math
import os
from pathlib import Path
import shutil
import subprocess
import time
import uuid


def peak_memory(process: subprocess.Popen) -> int:
    if os.name != "nt":
        return 0  # Explicitly unavailable on other platforms in this harness.
    class Counters(ctypes.Structure):
        _fields_ = [("cb", ctypes.c_ulong), ("PageFaultCount", ctypes.c_ulong)] + [
            (name, ctypes.c_size_t) for name in (
                "PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage",
                "QuotaPagedPoolUsage", "QuotaPeakNonPagedPoolUsage",
                "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage")]
    counters = Counters()
    counters.cb = ctypes.sizeof(counters)
    api = ctypes.windll.psapi.GetProcessMemoryInfo
    api.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_ulong]
    if api(int(process._handle), ctypes.byref(counters), counters.cb):
        return counters.PeakWorkingSetSize
    return 0


def generate(path: Path, target: int) -> int:
    header = b"id,amount,region,payload\n"
    row_bytes = 1024
    rows = math.ceil((target - len(header)) / row_bytes)
    pattern = []
    for index in range(10_007):
        prefix = f"{index:08d},{index % 1000:06d},r{index % 4},".encode()
        pattern.append(prefix + b"x" * (row_bytes - len(prefix) - 1) + b"\n")
    block = b"".join(pattern)
    with path.open("wb", buffering=8 * 1024 * 1024) as output:
        output.write(header)
        copies, remainder = divmod(rows, len(pattern))
        for _ in range(copies):
            output.write(block)
        output.write(b"".join(pattern[:remainder]))
    return rows


def measure(executable: Path, args: list[str], root: Path, label: str, profile: str) -> dict:
    env = os.environ.copy()
    temp = root / "temp"
    temp.mkdir(exist_ok=True)
    env.update(TEMP=str(temp), TMP=str(temp), POLARS_MAX_THREADS="4",
               CASSANDRA_MEMORY_MB="1024", POLARS_OOC_MEMORY_BUDGET_MB="1024",
               POLARS_OOC_SPILL_DIR=str(temp / "polars-spill"))
    report = root / f"{label}.run.json"
    command = [str(executable), *args, "--run-json", str(report),
               "--temp-dir", str(temp)]
    started = time.monotonic()
    peak = 0
    with (root / f"{label}.stdout").open("wb") as stdout, (root / f"{label}.stderr").open("wb") as stderr:
        process = subprocess.Popen(command, env=env, stdout=stdout, stderr=stderr,
                                   creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        try:
            next_progress = 0.0
            while process.poll() is None:
                peak = max(peak, peak_memory(process))
                now = time.monotonic()
                if now >= next_progress:
                    (root / "progress.json").write_text(json.dumps(dict(
                        pid=process.pid, label=label, elapsed_seconds=round(now-started, 1),
                        peak_working_set_bytes=peak)))
                    next_progress = now + 2
                if (root / "STOP").exists():
                    raise RuntimeError("Benchmark stop requested")
                time.sleep(0.1)
        except BaseException:
            if process.poll() is None:
                process.terminate()
            process.wait()
            raise
        peak = max(peak, peak_memory(process))
    if process.returncode:
        detail = (root / f"{label}.stderr").read_text(errors="replace")
        raise RuntimeError(f"{label} exited {process.returncode}: {detail}")
    run = json.loads(report.read_text())
    report_name = f"{run['plan']['input_bytes']}.{label}.run.json"
    shutil.copy2(report, root.parent / report_name)
    return dict(label=label, wall_seconds=round(time.monotonic() - started, 3),
                peak_working_set_bytes=peak or None, peak_workspace_bytes=run["peak_workspace_bytes"],
                external_sort_runs=run["external_sort_runs"], external_sort_bytes=run["external_sort_bytes"],
                rows_written=run["rows_written"], result_rows=run["result_rows"],
                execution_mode=run["plan"]["resolved_mode"], status=run["status"],
                polars_threads=4, memory_budget_mb=1024, profile=profile,
                report_file=report_name)


def response(root: Path, label: str) -> dict:
    output = (root / f"{label}.stdout").read_bytes()
    return json.loads(output[output.index(b"{"):])


def verify_written_rows(executable: Path, path: Path, expected: int, root: Path) -> int:
    env = os.environ.copy()
    env.update(TEMP=str(root / "temp"), TMP=str(root / "temp"), POLARS_MAX_THREADS="4")
    checked = subprocess.run([str(executable), "query", "SELECT COUNT(*) AS rows FROM data",
                              "--file", str(path), "--execution-mode", "chunked",
                              "--temp-dir", str(root / "temp")],
                             env=env, capture_output=True, check=True,
                             creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    result = json.loads(checked.stdout[checked.stdout.index(b"{"):])
    rows = int(result["result"]["preview"]["rows"][0][0])
    assert rows == expected, (rows, expected)
    return rows


def expected_bounds(rows: int) -> tuple[float, float]:
    # Exact histogram of the synthetic repeating sequence, independent of batching.
    cycles, remaining = divmod(rows, 10_007)
    histogram = [0] * 1000
    for index in range(10_007):
        histogram[index % 1000] += cycles + (index < remaining)
    def at(rank: int) -> int:
        count = 0
        for value, frequency in enumerate(histogram):
            count += frequency
            if count > rank:
                return value
        raise AssertionError("Rank outside fixture")
    def quantile(q: float) -> float:
        rank = (rows - 1) * q
        low, high = math.floor(rank), math.ceil(rank)
        return at(low) + (at(high) - at(low)) * (rank - low)
    return quantile(0.25), quantile(0.75)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--executable", type=Path, default=Path("target/debug/cassandra.exe"))
    parser.add_argument("--work-dir", type=Path, default=Path("target/backend-benchmarks"))
    parser.add_argument("--sizes", nargs="+", type=int, default=[1_200_000_000, 5_000_000_000])
    parser.add_argument("--keep-data", action="store_true")
    parser.add_argument("--input", type=Path, help="Reuse a synthetic 1024-byte-row fixture outside the owned output directory")
    parser.add_argument("--expected-rows", type=int)
    parser.add_argument("--profile", choices=["debug", "release"], default="debug")
    opts = parser.parse_args()
    if opts.input is not None and (opts.expected_rows is None or opts.expected_rows < 10_007):
        parser.error("--input requires --expected-rows of at least 10007")
    work = opts.work_dir.resolve()
    work.mkdir(parents=True, exist_ok=True)
    results = []
    for size in ([opts.input.stat().st_size] if opts.input else opts.sizes):
        root = work / f"owned-{uuid.uuid4().hex}"
        root.mkdir()
        try:
            # Running a private copy allows a developer to rebuild the CLI on Windows.
            executable = root / opts.executable.name
            shutil.copy2(opts.executable.resolve(), executable)
            source = opts.input.resolve() if opts.input else root / "input.csv"
            rows = opts.expected_rows if opts.input else generate(source, size)
            print(f"Generated {source.stat().st_size} bytes / {rows} rows", flush=True)
            conversion = measure(executable, ["convert", str(source), str(root / "converted.parquet"), "--compression", "zstd"], root, "conversion", opts.profile)
            assert conversion["rows_written"] == rows
            conversion["verified_rows"] = verify_written_rows(executable, root / "converted.parquet", rows, root)
            print(json.dumps(conversion), flush=True)
            entry = dict(input_bytes=source.stat().st_size, input_rows=rows, conversion=conversion, pipeline=None)
            results.append(entry)
            (work / "results.json").write_text(json.dumps(results, indent=2))
            contract = root / "contract.yaml"
            contract.write_text("rules:\n - {type: unique, column: id}\n - {type: row_count, min: 10007, max: 10007}\n")
            config = root / "pipeline.json"
            config.write_text(json.dumps(dict(sources=[dict(name="data", path=str(source))],
                transformations=[dict(action="impute", column="amount", strategy="median"),
                                 dict(action="winsorize", column="amount", lower=0.25, upper=0.75),
                                 dict(action="drop_duplicates", columns=["id"])],
                sink=dict(path=str(root / "pipeline.parquet"), compression="zstd"),
                quality=dict(contract=str(contract), mode="enforce"))))
            pipeline = measure(executable, ["pipeline", str(config)], root, "pipeline", opts.profile)
            assert pipeline["rows_written"] == 10_007
            assert pipeline["external_sort_runs"] > 0
            pipeline["verified_rows"] = verify_written_rows(executable, root / "pipeline.parquet", 10_007, root)
            amount = next(c for c in response(root, "pipeline")["result"]["profile"]["exact_columns"] if c["name"] == "amount")
            low, high = expected_bounds(rows)
            assert math.isclose(amount["min"], low, abs_tol=1e-9)
            assert math.isclose(amount["max"], high, abs_tol=1e-9)
            pipeline["verified_winsor_bounds"] = dict(lower=low, upper=high)
            entry["pipeline"] = pipeline
            (work / "results.json").write_text(json.dumps(results, indent=2))
            print(json.dumps(entry), flush=True)
        finally:
            if not opts.keep_data:
                # Delete only the fresh owned directory, after resolving its boundary.
                resolved = root.resolve()
                if resolved.parent != work or not resolved.name.startswith("owned-"):
                    raise RuntimeError("Refusing cleanup outside benchmark workspace")
                shutil.rmtree(resolved)


if __name__ == "__main__":
    main()
