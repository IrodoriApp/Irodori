"""Compare the signed ZIP tree to the cask, ignoring only Homebrew's documented mode changes."""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import sys


def inventory(root, installed):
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
            digest = hashlib.sha256()
            with path.open("rb") as stream:
                while block := stream.read(1024 * 1024):
                    digest.update(block)
            rows.append([name, "file", bool(info.st_mode & 0o100), digest.hexdigest()])
        else:
            raise ValueError(f"Unexpected entry: {name}")
    return f"{len(rows)}:{hashlib.sha256(json.dumps(rows).encode()).hexdigest()}"


if __name__ == "__main__":
    if sys.argv[2:] not in ([], ["--installed"]):
        raise SystemExit("Expected APP [--installed]")
    print(inventory(Path(sys.argv[1]), len(sys.argv) == 3))
