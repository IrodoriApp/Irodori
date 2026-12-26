"""Wrap a shared manual/managed ZIP for private review. Never an option on the public wrapper."""
import json
from pathlib import Path
import runpy
import sys


def package(dist, cache, destination, config, pins):
    tools = Path(__file__).resolve().parent
    wrapper = runpy.run_path(str(tools / "package-macos.py"))
    version, module = wrapper["check_candidate"](dist)
    policy = json.loads(pins.read_bytes())
    discovery = json.loads(config.read_bytes())
    main = module / "out/main"
    admission = main / "homebrew-admission.json"
    if (set(policy) != {"key", "hashes"} or admission.is_symlink() or
            json.loads(admission.read_bytes()) != {"protocol": 1, **policy, "discovery": discovery}):
        raise ValueError("Expected a shared candidate with the reviewed non-trial supervisor and discovery pins.")
    entry = (main / "index.js").read_text()
    if not all(value in entry for value in [
            "homebrew-supervisor", policy["key"], *policy["hashes"].values(), *discovery["publicKeys"]]):
        raise ValueError("The compiled main entry does not contain the expected pins.")
    notice = destination.with_name(destination.name + ".md")
    original = (tools / "MACOS-README.md").read_text()
    with notice.open("x") as out:
        out.write(f"# Private shared candidate {version} — never distribute\n\n"
                  "Apple Silicon, macOS 26+. Ad-hoc signed, not notarized. Keep quarantine and Gatekeeper. "
                  "This candidate can check for updates online. Manual installation in ~/Applications does "
                  "not register the editor. Only a separately verified first install can prepare a managed "
                  "copy. Follow the private review instructions before any launch. Back up shared folders "
                  "before upgrading. The source links below identify the base version.\n\n")
        out.write(original[original.index("**Select Sky model:"):])
    wrapper["wrap_checked"](dist, cache, destination, version, notice)


if __name__ == "__main__":
    if len(sys.argv) != 6:
        raise SystemExit("Expected DIST CACHE NEW_DIRECTORY DESKTOP.json PINS.json")
    package(*map(Path, sys.argv[1:]))
