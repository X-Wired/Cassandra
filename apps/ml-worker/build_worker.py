"""Freeze the local worker for the current desktop platform."""

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile


def main():
    source = Path(__file__).resolve().parent
    repo = source.parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=repo / "target" / "ml-bundle")
    parent = parser.parse_args().output.resolve()
    if not parent.is_relative_to(repo):
        parser.error("Choose an output directory inside the repository.")
    parent.mkdir(parents=True, exist_ok=True)
    destination = parent / "ml-worker"
    if (destination.is_symlink() or destination.resolve() != destination
            or (destination.exists() and not destination.is_dir())):
        parser.error("The worker destination must be a regular directory.")

    with tempfile.TemporaryDirectory(prefix="build-ml-", dir=parent) as folder:
        work = Path(folder)
        command = [
            sys.executable, "-m", "PyInstaller", "--noconfirm", "--onedir",
            "--name", "cassandra-ml-worker", "--distpath", str(work / "dist"),
            "--workpath", str(work / "build"), "--specpath", str(work),
            "--hidden-import", "pyarrow.parquet",
            "--collect-submodules", "skops.io",
        ]
        # skops loads its legacy serializers from a namespace package at runtime.
        for module in ("_general_v0", "_numpy_v0", "_numpy_v1"):
            command.extend(["--hidden-import", f"skops.io.old.{module}"])
        for package in ("scikit-learn", "numpy", "scipy", "pandas", "pyarrow", "skops"):
            command.extend(["--copy-metadata", package])
        environment = {**os.environ, "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}
        subprocess.run([*command, str(source / "worker.py")], check=True, env=environment)
        staged = work / "dist" / "cassandra-ml-worker"
        name = "cassandra-ml-worker.exe" if sys.platform == "win32" else "cassandra-ml-worker"
        response = subprocess.check_output([str(staged / name), "--probe"], timeout=30)
        if json.loads(response).get("protocol") != 1:
            raise RuntimeError("The packaged worker failed its protocol check.")
        previous = work / "previous"
        if destination.exists():
            destination.rename(previous)
        try:
            staged.rename(destination)
        except OSError:
            if previous.exists():
                previous.rename(destination)
            raise


if __name__ == "__main__":
    main()
