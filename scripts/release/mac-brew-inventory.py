"""Compare the signed ZIP tree to the cask, ignoring only Homebrew's documented mode changes."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys
import zipfile


def fingerprint(rows):
    return f"{len(rows)}:{hashlib.sha256(json.dumps(rows).encode()).hexdigest()}"


def file_hash(stream):
    digest = hashlib.sha256()
    while block := stream.read(1024 * 1024):
        digest.update(block)
    return digest.hexdigest()


def archive_inventory(path):
    """Read the publisher's ZIP without extracting or following any member."""
    rows = {}
    seen = set()
    total = 0
    with zipfile.ZipFile(path) as archive:
        for item in archive.infolist():
            name = item.filename.removesuffix("/")
            mode = item.external_attr >> 16
            total += item.file_size
            if (item.orig_filename != item.filename or
                    not name.isascii() or not name.isprintable() or
                    any(c in name for c in "\\:") or name.split("/")[0] != "Irodori.app" or
                    any(part in ("", ".", "..") for part in name.split("/")) or
                    name.lower() in seen or len(rows) >= 60000 or total > 3 * 1024**3 or
                    item.create_system != 3 or item.flag_bits & 1 or
                    item.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)):
                raise ValueError("Invalid or oversized Mac ZIP inventory.")
            seen.add(name.lower())
            relative = Path(name).relative_to("Irodori.app")
            if stat.S_ISDIR(mode) and item.is_dir() and not item.file_size and not mode & 0o6022:
                row = ["directory"]
            elif stat.S_ISLNK(mode) and not item.is_dir() and 0 < item.file_size <= 1024:
                target = archive.read(item).decode("ascii")
                if (not target.isprintable() or any(c in target for c in "\\:") or
                        any(p in ("", ".", "..") for p in target.split("/"))):
                    raise ValueError("Unsafe Mac ZIP link.")
                row = ["link", target]
            elif stat.S_ISREG(mode) and not item.is_dir() and not mode & 0o6022:
                with archive.open(item) as stream:
                    row = ["file", bool(mode & 0o100), file_hash(stream)]
            else:
                raise ValueError("Unsupported Mac ZIP entry.")
            rows[relative] = row
    if not rows or any(rows.get(p.parent) != ["directory"] for p in rows):
        raise ValueError("Missing or linked Mac ZIP parent.")
    return fingerprint([[str(path), *row] for path, row in sorted(rows.items())])


def inventory(root, installed):
    if not root.is_dir() or root.is_symlink() or root.resolve(strict=True) != root.absolute():
        raise ValueError("Expected a real, unlinked bundle directory.")
    root = root.absolute()
    rows = []
    getxattr = ctypes.CDLL(None).getxattr
    for path in [root, *sorted(root.rglob("*"))]:
        info = path.lstat()
        name = str(path.relative_to(root))
        if info.st_uid != os.getuid() or len(rows) >= 60000:
            raise ValueError(f"Unexpected ownership or oversized inventory: {name}")
        if stat.S_ISLNK(info.st_mode):
            target = os.readlink(path)
            if os.path.isabs(target) or root not in path.resolve(strict=True).parents:
                raise ValueError(f"Unsafe link: {name}")
            rows.append([name, "link", target])
            continue
        if info.st_mode & 0o6022:
            raise ValueError(f"Unsafe permissions: {name}")
        if installed:
            data = ctypes.create_string_buffer(4096)
            length = getxattr(os.fsencode(path), b"com.apple.quarantine", data, len(data), 0, 1)
            mark = data.raw[:length] if length > 0 else b""
            match = re.fullmatch(rb"([0-9a-f]{4});[0-9a-f]+;[^;\r\n]*;[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}", mark, re.I)
            if not match or not int(match.group(1), 16) & 1:
                raise ValueError(f"Unconfirmed quarantine: {name}")
        if stat.S_ISDIR(info.st_mode):
            rows.append([name, "directory"])
        elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
            with path.open("rb") as stream:
                rows.append([name, "file", bool(info.st_mode & 0o100), file_hash(stream)])
        else:
            raise ValueError(f"Unexpected entry: {name}")
    return fingerprint(rows)


if __name__ == "__main__":
    if sys.argv[2:] == ["--zip"]:
        print(archive_inventory(Path(sys.argv[1])))
    elif len(sys.argv) > 1 and sys.argv[2:] in ([], ["--installed"]):
        print(inventory(Path(sys.argv[1]), len(sys.argv) == 3))
    else:
        raise SystemExit("Expected APP [--installed] or ARCHIVE --zip")
