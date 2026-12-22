"""Temporary CVE-2026-137940 mitigation for the document engine's Pillow dependency.

Keep Pillow metadata intact for scanners. Remove the unused ImageMath Python
wrapper AND native module in disposable test/build installs only. The final
image is checked independently, without modification, as the runtime user.
"""

import json
import sys
from datetime import UTC, date, datetime
from importlib import invalidate_caches
from importlib.metadata import version
from importlib.util import find_spec
from pathlib import Path

import PIL

EXPIRES = date(2027, 1, 15)
CVE = "CVE-2026-137940"
PIN = "13.0.0"


def check_modules(prune=False):
    if version("pillow") != PIN or PIL.__version__ != PIN:
        raise SystemExit("Unexpected Pillow version: reassess ImageMath mitigation")
    root = Path(PIL.__file__).resolve().parent
    if prune:
        prefix = Path(sys.prefix).resolve()
        isolated = sys.prefix != sys.base_prefix and root.is_relative_to(prefix)
        if not isolated and root != Path("/install/lib/python3.11/site-packages/PIL"):
            raise SystemExit("Refusing to modify a shared install")
        if root.name != "PIL" or not (root / "ImageMath.py").is_file():
            raise SystemExit("Unexpected Pillow installation")
        for pattern in (
            "ImageMath.py",
            "_imagingmath.*",
            "__pycache__/ImageMath.*.pyc",
        ):
            for path in root.glob(pattern):
                if not path.resolve().is_relative_to(root):
                    raise SystemExit("Unexpected path outside Pillow")
                path.unlink()
        invalidate_caches()
    for name in ("PIL._imagingmath", "PIL.ImageMath"):
        if find_spec(name) is not None:
            raise SystemExit(f"Forbidden module is importable: {name}")
    if any(root.rglob("*imagingmath*")) or any(root.rglob("ImageMath.*")):
        raise SystemExit("ImageMath files found")
    import pikepdf
    from PIL import Image

    with pikepdf.Pdf.new() as doc:
        doc.add_blank_page()
    Image.new("RGB", (1, 1)).close()
    print(f"Pillow {PIN}: ImageMath and _imagingmath absent, core and pikepdf OK")


def check_audit(report, status, today):
    if status not in (0, 1) or not report["dependencies"]:
        raise SystemExit("Incomplete pip-audit run")
    findings = []
    pinned = 0
    for dep in report["dependencies"]:
        if "skip_reason" in dep:
            raise SystemExit("Skipped dependency in strict audit")
        name = dep["name"].lower()
        if name == "pillow" and dep["version"] == PIN:
            pinned += 1
        for finding in dep["vulns"]:
            findings.append((name, dep["version"], finding))
            print(name, dep["version"], finding["id"], finding["fix_versions"])
    if pinned != 1 or status != int(bool(findings)):
        raise SystemExit("Audit exit status or Pillow inventory mismatch")
    if not findings:
        return
    if len(findings) != 1:
        raise SystemExit("Additional vulnerability reported")
    name, release, issue = findings[0]
    if (name, release, issue["id"]) != ("pillow", PIN, CVE):
        raise SystemExit("Unapproved vulnerability")
    if issue["fix_versions"] != [] or today >= EXPIRES:
        raise SystemExit("Upgrade Pillow and retire the mitigation")
    print(
        f"::warning::{CVE} applies to removed ImageMath only. Exception expires {EXPIRES} UTC."
    )


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["prune"]:
            check_modules(prune=True)
        case ["verify"]:
            check_modules()
        case ["audit", path, status]:
            check_modules()
            check_audit(
                json.loads(Path(path).read_text()),
                int(status),
                datetime.now(UTC).date(),
            )
        case _:
            raise SystemExit("Expected prune, verify or audit <json> <exit-code>")
