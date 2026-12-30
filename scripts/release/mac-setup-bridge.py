"""Wrap the private offline verifier, never a managed editor or a public release."""
import base64
import json
from pathlib import Path
import runpy
import sys


def check_bridge(module, trust):
    main = module / "out/main"
    admission = main / "homebrew-admission.json"
    marker = main / "setup-bridge.json"
    if admission.exists() or admission.is_symlink() or marker.is_symlink():
        raise ValueError("A Setup bridge cannot have a supervisor.")
    if json.loads(marker.read_bytes()) != trust:
        raise ValueError("Expected the independently reviewed Setup bridge policy.")
    entry = (main / "index.js").read_text()
    if not all(value in entry for value in [
            "verify-irodori-setup", trust["publisher"], trust["enrollment"], *trust["config"]["publicKeys"]]):
        raise ValueError("Missing compiled Setup bridge pins.")


def package(dist, cache, destination, policy):
    tools = Path(__file__).resolve().parent
    wrapper = runpy.run_path(str(tools / "package-macos.py"))
    version, module = wrapper["check_candidate"](dist)
    trust = {
        "config": json.loads((policy / "desktop.json").read_bytes()),
        "enrollment": base64.b64encode((policy / "enrollment.der").read_bytes()).decode("ascii"),
        "publisher": base64.b64encode((policy / "setup.der").read_bytes()).decode("ascii"),
    }
    check_bridge(module, trust)
    notice = destination.with_name(destination.name + ".md")
    original = (tools / "MACOS-README.md").read_text()
    with notice.open("x") as out:
        out.write(f"# Private Setup bridge based on {version} — never distribute\n\n"
                  "Authenticate this manual ZIP separately before opening it. Keep quarantine and "
                  "Gatekeeper. This build is ad-hoc signed, not notarized. In the approved test "
                  "account only, use ~/Applications/Irodori.app. Back up shared folders first.\n\n"
                  "Choose Irodori → Verify Irodori Setup… and select the original Setup ZIP with "
                  "its .zip.signed file beside it. Verification is offline. It does not open or "
                  "install anything. Stop if verification fails or the file changes. The links "
                  "below identify the base sources, not this private build.\n\n")
        out.write(original[original.index("**Select Sky model:"):])
    wrapper["wrap_checked"](dist, cache, destination, version, notice)
    check_bridge(destination / "unpacked/Irodori.app/Contents/Resources/app", trust)


if __name__ == "__main__":
    if len(sys.argv) != 5:
        raise SystemExit("Expected DIST CACHE NEW_DIRECTORY TRUST")
    package(*map(Path, sys.argv[1:]))
