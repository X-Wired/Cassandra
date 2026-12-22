"""Create the Windows ZIP64 bundle and split oversized release assets."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile
import zipfile

RELEASE_LIMIT = 2 * 1024**3
PART_SIZE = 1900 * 1024**2
COPY_BLOCK = 8 * 1024**2


def checksum(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def split_archive(archive, stage, part_size=PART_SIZE):
    parts = []
    remaining = archive.stat().st_size
    with archive.open("rb") as source:
        while remaining:
            name = f"{archive.name}.{len(parts) + 1:03d}"
            path = stage / name
            part_bytes = min(remaining, part_size)
            digest = hashlib.sha256()
            with path.open("wb") as output:
                copied = 0
                while copied < part_bytes:
                    block = source.read(min(part_bytes - copied, COPY_BLOCK))
                    if not block:
                        raise OSError("The archive changed during splitting.")
                    output.write(block)
                    digest.update(block)
                    copied += len(block)
            parts.append(dict(name=name, bytes=part_bytes, sha256=digest.hexdigest()))
            remaining -= part_bytes
    return parts


def package(directory, include_neural):
    archive_name = "cassandra-windows-x64.zip"
    includes = [
        directory / "cassandra-desktop.exe",
        directory / "ml-worker" / "cassandra-ml-worker.exe",
    ]
    roots = [directory / "ml-worker"]
    if include_neural:
        roots.append(directory / "neural-worker")
        for engine in ("pytorch", "tensorflow"):
            includes.extend([
                roots[-1] / engine / "python.exe",
                roots[-1] / engine / "worker" / f"{engine}_worker.py",
            ])
    for executable in includes:
        if not executable.is_file():
            raise FileNotFoundError(executable)
    with tempfile.TemporaryDirectory(prefix="package-", dir=directory) as staging:
        stage = Path(staging)
        archive = stage / archive_name
        with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED,
                             compresslevel=1, allowZip64=True) as output:
            output.write(includes[0], includes[0].name)
            for root in roots:
                for path in sorted(root.rglob("*")):
                    if path.is_symlink():
                        raise ValueError(f"Unexpected symbolic link in worker package: {path}")
                    if path.is_file():
                        output.write(path, path.relative_to(directory))
        digest = checksum(archive)
        sha = stage / (archive_name + ".sha256")
        sha.write_text(f"{digest}  {archive_name}\n", encoding="ascii")
        parts = split_archive(archive, stage) if archive.stat().st_size >= RELEASE_LIMIT else []
        if parts:
            manifest = stage / (archive_name + ".parts.json")
            manifest.write_text(json.dumps(dict(
                archive=archive_name, bytes=archive.stat().st_size, sha256=digest, parts=parts,
            ), indent=2) + "\n", encoding="utf-8")
            for part in parts:
                os.replace(stage / part["name"], directory / part["name"])
        # Publish the manifest last so it never points at incomplete staged parts.
        os.replace(archive, directory / archive_name)
        os.replace(sha, directory / sha.name)
        manifest_name = archive_name + ".parts.json"
        if parts:
            os.replace(stage / manifest_name, directory / manifest_name)
        else:
            (directory / manifest_name).unlink(missing_ok=True)
        print(f"Built {directory / archive_name}")
        if parts:
            print(f"Distribute the {len(parts)} numbered parts and {manifest_name} on GitHub Releases.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path)
    parser.add_argument("--without-neural", action="store_true")
    args = parser.parse_args()
    package(args.directory.resolve(), not args.without_neural)
