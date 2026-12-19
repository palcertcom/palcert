"""Bounded, disposable layout worker. Its only output is geometry or a reason code."""

from __future__ import annotations

import json
import re
import resource
import sys
from pathlib import Path
from typing import Any

_PROGRAM = Path(__file__).with_name("reference.typ")
_GLYPHS = re.compile(rb'<use xlink:href="#([a-zA-Z0-9]+)"')


def reference_fonts(trial: Path | None = None) -> Any:
    import typst

    # Only this immutable installation's font set. A site building a licensed
    # font image must also bump the analyzer identity for that font set.
    folder = trial if trial is not None else _PROGRAM.with_name("reference-fonts")
    return typst.Fonts(include_system_fonts=False, font_paths=[folder] if folder.is_dir() else [])


def available_variants(fonts: Any) -> set[tuple[str, int, str]]:
    return {(f.family.casefold(), f.weight, f.style) for f in fonts.fonts()}


def _external_glyphs(payload: dict[str, Any], external: dict[tuple[str, int, str], Any]) -> bool:
    """Some fonts have a blank .notdef. Inspect trusted font maps directly."""
    from fontTools.ttLib import TTFont

    requested: dict[tuple[str, int, str], set[int]] = {}
    for section in payload["sections"]:
        for item in section["items"]:
            rows = (
                (row for cell in item["cells"] for row in cell["items"])
                if "cells" in item
                else iter([item])
            )
            for row in rows:
                for span in row.get("spans", ()):
                    if not span or "value" not in span:
                        continue
                    key = (span["font"].casefold(), span["weight"], span["style"])
                    if key in external:
                        requested.setdefault(key, set()).update(map(ord, span["value"]))
    for key, points in requested.items():
        face = external[key]
        with TTFont(face.path, fontNumber=face.index, lazy=True) as font:
            cmap = font.getBestCmap()
            if not cmap or any(cmap.get(code) in (None, ".notdef") for code in points):
                return False
    return True


def layout(data: str, trial: Path | None = None) -> dict[str, Any]:
    import typst

    fonts = reference_fonts(trial)
    variants = available_variants(fonts)
    if len(variants) != len(list(fonts.fonts())):
        return {"reason": "LAYOUT_FONT_AMBIGUOUS"}
    payload = json.loads(data)
    faces = payload["faces"]
    if any((s["font"].casefold(), s["weight"], s["style"]) not in variants for s in faces):
        return {"reason": "LAYOUT_FONT_UNAVAILABLE"}
    external = {(f.family.casefold(), f.weight, f.style): f for f in fonts.fonts() if f.path}
    if external:
        if not _external_glyphs(payload, external):
            return {"reason": "LAYOUT_GLYPH_MISSING"}
        # Only the bundled families rely on the separate .notdef calibration.
        payload["faces"] = [
            s for s in faces if (s["font"].casefold(), s["weight"], s["style"]) not in external
        ]
        data = json.dumps(payload, ensure_ascii=False)
    compiler = typst.Compiler(_PROGRAM, font_paths=fonts, sys_inputs={"data": data})
    pages, warnings = compiler.compile_with_warnings(format="svg", timestamp=0)
    if warnings or not isinstance(pages, list) or not 2 <= len(pages) <= 1001:
        return {"reason": "LAYOUT_UNRESOLVED"}
    # With fallback disabled the pinned SVG backend references the face's
    # .notdef outline for an unsupported glyph. Test the same faces and sizes
    # on a calibration page, never include that page in document coordinates.
    missing = _GLYPHS.findall(pages[0])
    if len(missing) != len(payload["faces"]):
        return {"reason": "LAYOUT_FONT_UNAVAILABLE"}
    missing_ids = set(missing)
    if any(missing_ids.intersection(_GLYPHS.findall(page)) for page in pages[1:]):
        return {"reason": "LAYOUT_GLYPH_MISSING"}
    marks = json.loads(compiler.query("metadata", field="value"))
    return {"pages": len(pages) - 1, "marks": marks}


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (10, 11))
    resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
    trial = Path(sys.argv[1]) if len(sys.argv) == 2 else None
    print(json.dumps(layout(sys.stdin.buffer.read().decode("utf-8"), trial)))
