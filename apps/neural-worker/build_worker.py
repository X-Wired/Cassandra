"""Package and verify one engine in its isolated CPython 3.13 environment."""

import argparse
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import sysconfig
import tempfile


def bundle_worker(source, work, engine):
    # Preserve CPython's Windows extension loader. Both engines have native
    # libraries that can fail to initialize under PyInstaller.
    staged = work / engine
    staged.mkdir()
    base = Path(sys.base_prefix)
    shutil.copy2(base / "python.exe", staged)
    for path in base.iterdir():
        if path.is_file() and (path.suffix.lower() in (".dll", ".pyd")
                               or path.name.lower() == "license.txt"):
            shutil.copy2(path, staged)
    lib = staged / "Lib"
    shutil.copytree(base / "Lib", lib,
                    ignore=shutil.ignore_patterns("site-packages", "__pycache__", "ensurepip"))
    if (base / "DLLs").is_dir():
        shutil.copytree(base / "DLLs", staged / "DLLs")
    shutil.copytree(
        sysconfig.get_path("purelib"), lib / "site-packages",
        ignore=shutil.ignore_patterns("__pycache__", "pip", "pip-*.dist-info", "PyInstaller",
                                      "pyinstaller*.dist-info", "_pyinstaller_hooks_contrib",
                                      "include", "*.lib"),
    )
    (staged / "python313._pth").write_text(
        ".\nLib\nDLLs\nLib\\site-packages\nworker\nimport site\n", encoding="ascii"
    )
    scripts = staged / "worker"
    scripts.mkdir()
    entry = f"{engine}_worker.py"
    for file in ("neural_worker.py", "neural_train.py", "neural_techniques.py",
                 "neural_encoding.py", "neural_predict.py", entry):
        shutil.copy2(source / file, scripts)
    return staged, [str(staged / "python.exe"), "-I", "-B", str(scripts / entry)]


def main():
    source = Path(__file__).resolve().parent
    repo = source.parents[1]
    parser = argparse.ArgumentParser()
    parser.add_argument("engine", choices=("pytorch", "tensorflow"))
    parser.add_argument("--output", type=Path, default=repo / "target" / "neural-bundle")
    args = parser.parse_args()
    if sys.platform != "win32" or sys.version_info[:2] != (3, 13) or struct.calcsize("P") != 8:
        parser.error("Use Windows x64 CPython 3.13.")
    parent = args.output.resolve()
    if not parent.is_relative_to(repo):
        parser.error("Choose an output directory inside the repository.")
    workers = parent / "neural-worker"
    if workers.is_symlink() or workers.resolve() != workers:
        parser.error("The worker destination must be inside the output directory.")
    workers.mkdir(parents=True, exist_ok=True)
    destination = workers / args.engine
    if (destination.is_symlink()
            or destination.resolve() != destination
            or (destination.exists() and not destination.is_dir())):
        parser.error("The worker destination must be a regular directory.")
    with tempfile.TemporaryDirectory(prefix=f"build-{args.engine}-", dir=parent) as folder:
        work = Path(folder)
        staged, command = bundle_worker(source, work, args.engine)
        response = json.loads(subprocess.check_output([*command, "--probe"], timeout=90))
        if (response.get("kind") != "ready" or response.get("protocol") != 1
                or response.get("engine") != args.engine or not response.get("devices")):
            raise RuntimeError(f"The packaged worker failed its protocol check: {response}")
        previous = work / "previous"
        if destination.exists():
            destination.rename(previous)
        try:
            staged.rename(destination)
        except OSError:
            if previous.exists():
                previous.rename(destination)
            raise
        print(json.dumps(response, ensure_ascii=False))


if __name__ == "__main__":
    main()
