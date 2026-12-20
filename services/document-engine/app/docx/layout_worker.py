"""Bounded, disposable layout worker. Its only output is geometry or a reason code."""

from __future__ import annotations

import json
import re
import resource
import sys
from collections.abc import Iterator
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


def render_spans(payload: dict[str, Any]) -> Iterator[dict[str, Any]]:
    """The exact same text fragments drive resolution and physical glyph checks."""
    for section in payload["sections"]:
        for item in section["items"]:
            rows = (
                (row for cell in item["cells"] for row in cell["items"])
                if "cells" in item
                else iter([item])
            )
            for owner in rows:
                parts = [owner] + [p for box in owner.get("overlays", ()) for p in box["items"]]
                for span in (s for row in parts for s in [row.get("label"), *row.get("spans", ())]):
                    if not span or "value" not in span:
                        continue
                    yield span


def _external_glyphs(payload: dict[str, Any], external: dict[tuple[str, int, str], Any]) -> bool:
    """Some fonts have a blank .notdef. Inspect trusted font maps directly."""
    from fontTools.ttLib import TTFont

    requested: dict[tuple[str, int, str], set[int]] = {}
    for span in render_spans(payload):
        key = (span["font"].casefold(), span["weight"], span["style"])
        if key in external:
            requested.setdefault(key, set()).update(map(ord, span["value"]))
    for key, points in requested.items():
        face = external[key]
        with TTFont(face.path, fontNumber=face.index, lazy=True) as font:
            cmap = font.getBestCmap()
            # Some legacy symbol faces have only a Microsoft Symbol map.
            # Read an exact private code in that face. Never shift a byte into
            # the private range or infer an equivalent Unicode character.
            if cmap is None and all(0xF000 <= code <= 0xF0FF for code in points):
                symbol = font["cmap"].getcmap(3, 0)
                if symbol is not None:
                    cmap = symbol.cmap
            if not cmap or any(cmap.get(code) in (None, ".notdef") for code in points):
                return False
    return True


def _reflow(payload: dict[str, Any], marks: list[dict[str, Any]]) -> bool | None:
    """Apply only unambiguous, single-corridor square wraps.

    Return None if the paragraph would need line-by-line or two-sided flow.
    Each pass starts from the original indents, even if pagination moved.
    """
    positions: dict[int, list[dict[str, Any]]] = {}
    for mark in marks:
        positions.setdefault(mark["id"], []).append(mark)
    changed = False
    for section in payload["sections"]:
        items = section["items"]
        width = section["width"] - section["left"] - section["right"]
        bands = []
        for row in items:
            if "wrap" not in row and "overlays" not in row:
                continue
            pos = positions[row["id"]][0]
            for box in row.get("overlays", ()):
                top = pos["y"] + box["y"]
                if top < 0 or top + box["height"] > section["height"]:
                    return None
            if "wrap" in row:
                a = row["wrap"]
                y0, y1 = pos["y"] + a["y0"], pos["y"] + a["y1"]
                if y0 < 0 or y1 > section["height"]:
                    return None
                bands.append((pos["page"], y0, y1, a))
        if not bands:
            continue
        for row in items:
            if "separator" in row:
                continue
            if "cells" in row:
                # A table may span the whole band with no cell marker inside it.
                # Bound it from the first to the last cell on all covered pages.
                cells = [part for cell in row["cells"] for part in cell["items"]]
                start = min(
                    (m["page"], m["y"] - 3) for part in cells for m in positions[part["id"]]
                )
                stop = max(
                    (m["page"], m["y"] + max(part["size"], part["fixedHeight"]) + 3)
                    for part in cells
                    for m in positions[part["id"]]
                )
                if any(
                    start < (page, bottom) and stop > (page, top) for page, top, bottom, _ in bands
                ):
                    return None
                continue
            if (
                not row["boxWidth"]
                and not row["label"]
                and not any(
                    s and ("previewWidth" in s or s.get("value", "").strip()) for s in row["spans"]
                )
            ):
                continue
            points = positions[row["id"]]
            first, last = points[0], points[-1]
            left, right = row.setdefault("original", (row["left"], row["right"]))
            for page, top, bottom, a in bands:
                if page < first["page"] or page > last["page"]:
                    continue
                if page == first["page"] and first["y"] >= bottom:
                    continue
                end = last["y"] + max(row["fixedHeight"], row["size"])
                if page == last["page"] and end <= top:
                    continue
                if a["x1"] <= left or a["x0"] >= width - right:
                    continue
                if (
                    len(points) != 2
                    or first["page"] != last["page"]
                    or first["y"] < top
                    or end > bottom
                ):
                    return None
                before, after = a["x0"] - left, width - right - a["x1"]
                side = a["side"]
                if side == "bothSides" and min(before, after) > 0:
                    return None
                if side == "largest" and before == after:
                    return None
                if side == "left" or (side != "right" and before > after):
                    right = width - a["x0"]
                else:
                    left = a["x1"]
                if width - left - right - max(row["first"], row["hanging"]) < max(
                    row["size"], row["boxWidth"]
                ):
                    return None
            if (left, right) != (row["left"], row["right"]):
                row["left"], row["right"] = left, right
                changed = True
    return changed


def _line_boxes(payload: dict[str, Any], external: dict[tuple[str, int, str], Any]) -> bool:
    """Read physical vertical metrics only in the isolated trial worker."""
    from fontTools.ttLib import TTFont

    cache: dict[tuple[str, int, str], tuple[float, float]] = {}

    def dimensions(key: tuple[str, int, str]) -> tuple[float, float]:
        if key not in cache:
            face = external[key]
            with TTFont(face.path, fontNumber=face.index, lazy=True) as font:
                h = font["hhea"]
                em = font["head"].unitsPerEm
                cache[key] = ((h.ascent + h.lineGap) / em, -h.descent / em)
        return cache[key]

    def apply(row: dict[str, Any], last: bool) -> bool:
        if "spans" not in row or "hiddenMark" in row:
            return True
        metrics = []
        # A large run must not set the height of subsequent wrapped lines.
        # Preserve the section-end interline calculation and fixed line modes.
        mixed_sizes = (
            row["lineValue"] == 1
            and len({s["size"] for s in row["spans"] if s and "value" in s}) > 1
        )
        per_span = (
            (None in row["spans"] or mixed_sizes)
            and row.get("lineMode", "AUTO") == "AUTO"
            and not last
        )
        visible_text = any(s and s.get("value", "").strip(" ") for s in row["spans"])
        for span in [row["label"], *row["spans"]]:
            if row.get("reserveMarker") and span is row["label"]:
                continue
            if span and "previewWidth" in span:
                return True
            if not span or "value" not in span:
                continue
            key = (span["font"].casefold(), span["weight"], span["style"])
            if key not in external:
                return False
            if (
                visible_text
                and not per_span
                and not span["value"].strip(" ")
                and span is row["spans"][0]
            ):
                continue
            up, down = dimensions(key)
            metrics.append((up * span["size"], down * span["size"]))
            if per_span:
                # Manual breaks may separate a large heading from a smaller subtitle.
                span["up"] = up * span["size"]
                span["down"] = ((up + down) * row["lineValue"] - up) * span["size"]
        if not metrics:
            # Unknown paragraph marks retain the reference box, never a system font.
            key = (
                row.get("markFamily", "").casefold(),
                row.get("markWeight", 400),
                row.get("markStyle", "normal"),
            )
            if key not in external and "markFamily" in row:
                # Empty marks have no ink. A family metric is not glyph coverage.
                key = (row["markFamily"].casefold(), 400, "normal")
            if not row["fixedHeight"] or key not in external:
                return True
            up, down = dimensions(key)
            size = row.get("markSize", row["size"])
            if row["boxWidth"]:
                # For a standalone drawing the declared extent supplies the
                # line itself. Only extra leading comes from the mark face.
                if row.get("lineMode", "AUTO") == "AUTO" and row["lineValue"] >= 1:
                    row["fixedHeight"] += (row["lineValue"] - 1) * (up + down) * size
                else:
                    row["fixedHeight"] += down * size
                return True
            metrics.append((up * size, down * size))
        ascent = max(a for a, _ in metrics)
        natural = ascent + max(b for _, b in metrics)
        value = row["lineValue"]
        mode = row.get("lineMode", "AUTO")
        height = (
            value
            if mode == "EXACT"
            else max(natural, value)
            if mode == "AT_LEAST"
            else natural * value
        )
        if not 0 < ascent <= natural <= 500 or not 0 < height <= 500:
            return False
        if "leadingBreakFace" in row:
            face = row["leadingBreakFace"]
            key = (face["font"].casefold(), face["weight"], face["style"])
            if key in external:
                a, b = dimensions(key)
                empty_height = (a + b) * face["size"]
                if 0 < empty_height <= 500:
                    row["emptyLine"] = empty_height
        if row["fixedHeight"]:
            row["fixedHeight"] = height
        else:
            # Interline space is not a mandatory trailing line at a section boundary.
            if last and mode == "AUTO" and height > natural:
                row["interline"] = height - natural
                height = natural
            row["up"] = min(ascent, height)
            row["down"] = height - row["up"]
        return True

    for section in payload["sections"]:
        for item in section["items"]:
            rows = [p for c in item["cells"] for p in c["items"]] if "cells" in item else [item]
            for row in rows:
                # Otherwise the positioned block inherits its owner's text
                # edges, collapsing successive lines even at 1.5 spacing.
                for box in row.get("overlays", ()):
                    for paragraph in box["items"]:
                        if paragraph.get("omitBefore"):
                            paragraph["before"] = 0
                        if paragraph.get("omitAfter"):
                            paragraph["after"] = 0
                        if not apply(paragraph, False):
                            return False
                if not apply(row, row is section["items"][-1]):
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
    if payload.get("calibrate") and (
        not trial or not external or not _line_boxes(payload, external)
    ):
        return {"reason": "LAYOUT_METRICS_UNAVAILABLE"}
    if external:
        if not _external_glyphs(payload, external):
            return {"reason": "LAYOUT_GLYPH_MISSING"}
        # Only the bundled families rely on the separate .notdef calibration.
        payload["faces"] = [
            s for s in faces if (s["font"].casefold(), s["weight"], s["style"]) not in external
        ]
        data = json.dumps(payload, ensure_ascii=False)
    for _ in range(4):
        compiler = typst.Compiler(_PROGRAM, font_paths=fonts, sys_inputs={"data": data})
        pages, warnings = compiler.compile_with_warnings(format="svg", timestamp=0)
        if warnings or not isinstance(pages, list) or not 2 <= len(pages) <= 1001:
            return {"reason": "LAYOUT_UNRESOLVED"}
        marks = json.loads(compiler.query("metadata", field="value"))
        changed = _reflow(payload, marks)
        if changed is None:
            return {"reason": "LAYOUT_WRAP_UNRESOLVED"}
        if not changed:
            break
        data = json.dumps(payload, ensure_ascii=False)
    else:
        return {"reason": "LAYOUT_WRAP_UNRESOLVED"}
    # With fallback disabled the pinned SVG backend references the face's
    # .notdef outline for an unsupported glyph. Test the same faces and sizes
    # on a calibration page, never include that page in document coordinates.
    missing = _GLYPHS.findall(pages[0])
    if len(missing) != len(payload["faces"]):
        return {"reason": "LAYOUT_FONT_UNAVAILABLE"}
    missing_ids = set(missing)
    if any(missing_ids.intersection(_GLYPHS.findall(page)) for page in pages[1:]):
        return {"reason": "LAYOUT_GLYPH_MISSING"}
    return {"pages": len(pages) - 1, "marks": marks}


if __name__ == "__main__":
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (10, 11))
    resource.setrlimit(resource.RLIMIT_AS, (1024**3, 1024**3))
    trial = Path(sys.argv[1]) if len(sys.argv) == 2 else None
    print(json.dumps(layout(sys.stdin.buffer.read().decode("utf-8"), trial)))
