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


def reference_fonts() -> Any:
    import typst

    # Only this immutable installation's font set. A site building a licensed
    # font image must also bump the analyzer identity for that font set.
    folder = _PROGRAM.with_name("reference-fonts")
    return typst.Fonts(include_system_fonts=False, font_paths=[folder] if folder.is_dir() else [])


def available_variants(fonts: Any) -> set[tuple[str, int, str]]:
    return {(f.family.casefold(), f.weight, f.style) for f in fonts.fonts()}


def layout(data: str) -> dict[str, Any]:
    import typst

    fonts = reference_fonts()
    variants = available_variants(fonts)
    faces = json.loads(data)["faces"]
    if any((s["font"].casefold(), s["weight"], s["style"]) not in variants for s in faces):
        return {"reason": "LAYOUT_FONT_UNAVAILABLE"}
    compiler = typst.Compiler(_PROGRAM, font_paths=fonts, sys_inputs={"data": data})
    pages, warnings = compiler.compile_with_warnings(format="svg", timestamp=0)
    if warnings or not isinstance(pages, list) or not 2 <= len(pages) <= 1001:
        return {"reason": "LAYOUT_UNRESOLVED"}
    # With fallback disabled the pinned SVG backend references the face's
    # .notdef outline for an unsupported glyph. Test the same faces and sizes
    # on a calibration page, never include that page in document coordinates.
    missing = _GLYPHS.findall(pages[0])
    if len(missing) != len(faces):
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
    print(json.dumps(layout(sys.stdin.buffer.read().decode("utf-8"))))
