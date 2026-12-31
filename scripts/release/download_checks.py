"""Checks shared by the public desktop downloads, independent of the archive format."""

import hashlib
import json
import os
from pathlib import Path


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def audit_tree(root):
    forbidden = {
        os.fsencode(p) + b"/"
        for p in (Path.home(), Path.home().resolve(), Path.cwd().resolve())
        if p != Path("/")
    }
    overlap = max((len(value) for value in forbidden), default=1) - 1
    failures = []
    count = 0
    for dirname, dirs, names in os.walk(root, followlinks=False):
        for name in dirs + names:
            path = Path(dirname) / name
            relative = path.relative_to(root)
            if path.is_symlink():
                if path.readlink().is_absolute() or not path.exists() or not path.resolve().is_relative_to(root):
                    failures.append(f"Nonportable link: {relative}")
                continue
            if path.stat().st_mode & 0o6022:
                failures.append(f"Group/world writable or set-id application entry: {relative}")
            if path.is_dir():
                continue
            if not path.is_file():
                failures.append(f"Unexpected special file: {relative}")
                continue
            if name.startswith(("libx265.", "libde265.", "libheif.", "libheif-")) and (
                    ".so" in name or name.endswith((".a", ".dylib", ".wasm"))):
                failures.append(f"Unexpected bundled system HEIF library: {relative}")
            count += 1
            suffix = b""
            with path.open("rb") as stream:
                while block := stream.read(1024 * 1024):
                    block = suffix + block
                    if any(value in block for value in forbidden):
                        failures.append(f"Workstation path in {relative}")
                        break
                    suffix = block[-overlap:] if overlap else b""
    print(f"Scanned {count} regular files for workstation paths and checked link destinations.")
    return failures


def check_native_checksum(directory):
    records = [line.split("  ", 1) for line in (directory / "SHA256SUMS").read_text().splitlines()
               if line and not line.startswith("#")]
    if len(records) != 1 or len(records[0]) != 2 or Path(records[0][1]).name != records[0][1]:
        raise ValueError(f"Invalid native checksum manifest: {directory}")
    expected, name = records[0]
    if sha256(directory / name) != expected:
        raise ValueError(f"Native executable changed: {name}")


def check_system_heic(app):
    directory = app / "out/main/heic"
    expected = {"irodori-heic", "LICENSE-MIT", "SHA256SUMS"}
    if {p.name for p in directory.iterdir()} != expected or any(
            p.is_symlink() or not p.is_file() for p in directory.iterdir()):
        raise ValueError("Only the system HEIC adapter, checksum and notice may ship.")
    if (directory / "SHA256SUMS").read_text() != f"{sha256(directory / 'irodori-heic')}  irodori-heic\n":
        raise ValueError("Unexpected system HEIC adapter checksum.")


def audit_automatic_models(app, notice, original_notice):
    # Review the exact EoMT and BiRefNet bundle before changing these pins.
    models = app / "out/main/object-selection-model/automatic"
    pins = {
        "manifest.json": "e5f5e88a56e268ed3f724a878536e1b6051b0c48f3488beae2c03bfecbb5f383",
        "NOTICE": "87286040c4d43bafc99f3d071926cda8947e4b66012f4c5f189bb0739fde1672",
        "LICENSE-EoMT.txt": "0299d15a2f1a7f03c2577fecb7bac793ac558a29e89bec9f6bddf29c850a2812",
        "LICENSE-DINOv2.txt": "600cc67cc4cb2f5ea317dcfc687ad1c74dc4bec8782bbe9db0afd83513b935b7",
        "LICENSE-BiRefNet.txt": "92a7089e0915fc32bc40067560b398f1e6a7a5958abd7d04eda393629a5acefb",
    }
    if models.is_symlink() or not models.is_dir():
        return ["Expected a bundled automatic selection model directory."]
    failures = []
    for file, digest in pins.items():
        path = models / file
        if path.is_symlink() or not path.is_file() or sha256(path) != digest:
            failures.append(f"Missing or unreviewed automatic model metadata or terms: {file}")
    text = notice.read_bytes() if notice.is_file() else b""
    if (text != original_notice.read_bytes() or
            b"**Select Sky model: EoMT-S (MIT).**" not in text):
        failures.append("The user-facing Select Sky notice and source directions are missing or changed.")
    if failures:
        return failures

    # A recursive copy can retain old restricted chunks beyond the new two-part graph.
    parts = {part["file"]: part["sha256"]
             for component in json.loads((models / "manifest.json").read_bytes())["components"]
             for part in component["parts"]}
    expected = set(pins) | set(parts) | {"README.md"}
    if ({p.name for p in models.iterdir()} != expected or
            any(p.is_symlink() or not p.is_file() for p in models.iterdir())):
        return ["Unexpected or missing automatic selection model files."]
    for file, digest in parts.items():
        if sha256(models / file) != digest:
            failures.append(f"Model part does not match manifest: {file}")
    return failures
