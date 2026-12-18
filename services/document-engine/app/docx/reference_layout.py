"""Reference pagination from final-view nodes. Never open the DOCX in a renderer."""

from __future__ import annotations

import json
import os
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from app.docx.model import ParagraphNode, StructuralModel, TableNode
from app.docx.nodes import Story
from app.docx.properties import LineSpacingMode
from app.docx.sections import PageSetup
from app.docx.warnings import WarningCode, WarningCollector


@dataclass(frozen=True)
class Layout:
    reason: str
    pages: int | None = None
    spans: dict[str, tuple[int, int]] = field(default_factory=dict)
    top_millipoints: dict[str, int] = field(default_factory=dict)


class _UnavailableError(Exception):
    pass


def _setup(s: PageSetup) -> dict[str, Any]:
    w, h = s.width_twips, s.height_twips
    if not w or not h or not (2000 <= w <= 40000 and 2000 <= h <= 40000):
        raise _UnavailableError("LAYOUT_GEOMETRY_UNKNOWN")
    if (
        s.column_count not in (None, 1)
        or s.gutter_twips
        or s.section_break_type not in (None, "nextPage")
    ):
        raise _UnavailableError("LAYOUT_SECTION_UNSUPPORTED")
    margins = (s.margin_top_twips, s.margin_bottom_twips, s.margin_left_twips, s.margin_right_twips)
    if any(m is None or m < 0 for m in margins):
        raise _UnavailableError("LAYOUT_GEOMETRY_UNKNOWN")
    top, bottom, left, right = [(m or 0) / 20 for m in margins]
    if w / 20 - left - right < 72 or h / 20 - top - bottom < 72:
        raise _UnavailableError("LAYOUT_GEOMETRY_UNKNOWN")
    return {
        "width": w / 20,
        "height": h / 20,
        "top": top,
        "bottom": bottom,
        "left": left,
        "right": right,
        "items": [],
    }


def _rows(
    p: ParagraphNode, index: int, faces: dict[tuple[Any, ...], dict[str, Any]]
) -> list[dict[str, Any]]:
    props = p.effective
    if p.numbering is not None:
        raise _UnavailableError("LAYOUT_NUMBERING_UNSUPPORTED")

    def flag(key: str) -> bool:
        v = props.on_off.get(key)
        return bool(v and v.value)

    groups: list[list[Any]] = [[]]
    sizes: list[float] = []
    for run in p.runs:
        if not run.visible:
            continue
        breaks = dict(run.breaks)
        offset = 0
        for seg in run.segments:
            stop = offset + seg.length
            family = seg.font_family
            if not family or not seg.font_size_points:
                if run.text[offset:stop].strip() or any(
                    k not in breaks for k in range(offset, stop)
                ):
                    raise _UnavailableError("LAYOUT_FONT_UNRESOLVED")
                family = "DejaVu Sans Mono"
            size = float(seg.font_size_points or 12)
            if not 4 <= size <= 96 or len(family) > 128:
                raise _UnavailableError("LAYOUT_FONT_UNRESOLVED")
            suffix = "Cs" if seg.slot == "cs" else ""
            bold = run.effective.toggle("b" + suffix)
            italic = run.effective.toggle("i" + suffix)
            style = "italic" if italic and italic.value else "normal"
            weight = 700 if bold and bold.value else 400
            face = {"font": family, "size": size, "style": style, "weight": weight}
            start = offset
            for pos in range(offset, stop + 1):
                if pos < stop and pos not in breaks:
                    continue
                if pos > start:
                    faces[(family, weight, style, size)] = face
                    sizes.append(size)
                    groups[-1].append({**face, "value": run.text[start:pos]})
                if pos < stop:
                    if breaks[pos] == "page":
                        groups.append([])
                    elif breaks[pos] in ("cr", "textWrapping"):
                        groups[-1].append(None)
                    else:
                        raise _UnavailableError("LAYOUT_BREAK_UNSUPPORTED")
                start = pos + 1
            offset = stop
    if not sizes:
        raise _UnavailableError("LAYOUT_EMPTY_PARAGRAPH")
    size = max(sizes)
    line = props.line_spacing
    mode = props.line_spacing_mode
    if mode and mode.value != LineSpacingMode.AUTO:
        raise _UnavailableError("LAYOUT_SPACING_UNSUPPORTED")
    multiple = float(line.value) if line else 1
    if not 1 <= multiple <= 4:
        raise _UnavailableError("LAYOUT_SPACING_UNSUPPORTED")
    rtl = flag("bidi")
    left = float(props.indent_start_points.value) if props.indent_start_points else 0
    right = float(props.indent_end_points.value) if props.indent_end_points else 0
    if rtl:
        left, right = right, left
    first = float(props.first_line_indent_points.value) if props.first_line_indent_points else 0
    hanging = float(props.hanging_indent_points.value) if props.hanging_indent_points else 0
    before = float(props.spacing_before_points.value) if props.spacing_before_points else 0
    after = float(props.spacing_after_points.value) if props.spacing_after_points else 0
    if not all(0 <= n <= 500 for n in (before, after, first, hanging, left, right)):
        raise _UnavailableError("LAYOUT_INDENT_UNSUPPORTED")
    rows = []
    for part, spans in enumerate(groups):
        if not spans:
            raise _UnavailableError("LAYOUT_BREAK_AMBIGUOUS")
        rows.append(
            {
                "id": index,
                "spans": spans,
                "size": size,
                "rtl": rtl,
                "keep": flag("keepLines"),
                "align": props.alignment.value if props.alignment else "start",
                "sticky": flag("keepNext"),
                "leading": size * (1.2 * multiple - 0.75),
                "first": first if not part else 0,
                "hanging": hanging,
                "before": before if not part else 0,
                "after": after if part == len(groups) - 1 else 0,
                "left": left,
                "right": right,
                "newpage": bool(part or flag("pageBreakBefore")),
            }
        )
    return rows


def _table(
    table: TableNode, by_id: dict[str, list[dict[str, Any]]], available: float
) -> dict[str, Any]:
    widths: list[float] = []
    cells = []
    for row in table.rows:
        current = []
        for cell in row.cells:
            if cell.grid_span != 1 or not cell.width_twips or cell.width_twips < 360:
                raise _UnavailableError("LAYOUT_TABLE_UNSUPPORTED")
            current.append(cell.width_twips / 20)
            items = []
            for key in cell.paragraph_ids:
                parts = by_id.get(key, [])
                if len(parts) != 1 or parts[0]["newpage"]:
                    raise _UnavailableError("LAYOUT_TABLE_UNSUPPORTED")
                items.extend(parts)
            if not items:
                raise _UnavailableError("LAYOUT_TABLE_UNSUPPORTED")
            cells.append(items)
        if not current or (widths and widths != current) or sum(current) > available:
            raise _UnavailableError("LAYOUT_TABLE_UNSUPPORTED")
        widths = current
    if not widths:
        raise _UnavailableError("LAYOUT_TABLE_UNSUPPORTED")
    return {"newpage": False, "widths": widths, "cells": cells}


def _render(data: dict[str, Any], nodes: list[ParagraphNode]) -> Layout:
    payload = json.dumps(data, ensure_ascii=False).encode()
    if len(payload) > 4_000_000:
        return Layout("LAYOUT_LIMIT")
    worker = Path(__file__).with_name("layout_worker.py")
    try:
        # Fixed local executable and template. No arguments, paths or executable
        # code originate in the document. Suppress diagnostics containing text.
        proc = subprocess.run(  # noqa: S603
            [sys.executable, str(worker)],
            input=payload,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=14,
            check=True,
            env={
                "RAYON_NUM_THREADS": "1",
                "PYTHONPATH": os.environ.get("PYTHONPATH", ""),
                "PYTHONDONTWRITEBYTECODE": "1",
                "PYTHONUTF8": "1",
            },
        )
        result = json.loads(proc.stdout)
        if "reason" in result:
            return Layout(result["reason"])
        count = int(result["pages"])
        spans: dict[str, tuple[int, int]] = {}
        tops: dict[str, int] = {}
        marks = result["marks"]
        if not marks or len(marks) % 2:
            return Layout("LAYOUT_MARKER_MISMATCH")
        for start, end in zip(marks[::2], marks[1::2], strict=True):
            a, b = start["page"], end["page"]
            if (
                start["edge"] != "start"
                or end["edge"] != "end"
                or start["id"] != end["id"]
                or not 1 <= a <= b <= count
                or not 0 <= start["id"] < len(nodes)
            ):
                return Layout("LAYOUT_MARKER_MISMATCH")
            node = nodes[start["id"]]
            key = node.locator.node_id
            if not 0 <= start["y"] <= 2000:
                return Layout("LAYOUT_MARKER_MISMATCH")
            tops.setdefault(key, round(start["y"] * 1000))
            spans[key] = (spans.get(key, (a, b))[0], b)
        if len(spans) != len(nodes):
            return Layout("LAYOUT_MARKER_MISMATCH")
        return Layout("REFERENCE_V1", count, spans, tops)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return Layout("LAYOUT_WORKER_UNAVAILABLE")


def measure_layout(model: StructuralModel, warnings: WarningCollector) -> Layout:
    """Only the explicit, bounded single-column profile can supply page evidence."""
    if any(
        warnings.has(code)
        for code in (
            WarningCode.UNSUPPORTED_MARKUP,
            WarningCode.PART_UNREADABLE,
            WarningCode.NODE_ID_TRUNCATED,
            WarningCode.STYLE_CYCLE,
            WarningCode.STYLE_PARENT_MISSING,
            WarningCode.REVISION_MARKUP_PARTIAL,
            WarningCode.STYLE_CHAIN_TOO_DEEP,
            WarningCode.TABLE_STYLE_CONDITIONAL_IGNORED,
        )
    ):
        return Layout("LAYOUT_INCOMPLETE")
    if (
        model.drawings
        or model.equations
        or model.notes
        or model.mirror_margins
        or any(t.depth or t.story != Story.MAIN_DOCUMENT for t in model.tables)
        or any(s.headers or s.footers for s in model.sections)
        or any(p.story == Story.TEXTBOX for p in model.paragraphs)
    ):
        return Layout("LAYOUT_COMPLEX_OBJECT")
    nodes = [
        p
        for p in model.paragraphs
        if p.story == Story.MAIN_DOCUMENT and p.revision.visible_in_final
    ]
    if (
        not nodes
        or len(nodes) > 4000
        or len(model.sections) > 64
        or sum(len(r.text) for p in nodes for r in p.runs) > 180000
    ):
        return Layout("LAYOUT_LIMIT")
    try:
        pages = [_setup(s.page_setup) for s in model.sections]
        faces: dict[tuple[Any, ...], dict[str, Any]] = {}
        by_id = {p.locator.node_id: _rows(p, i, faces) for i, p in enumerate(nodes)}
        if not 1 <= len(faces) <= 32:
            return Layout("LAYOUT_LIMIT")
        tables = {
            key: t
            for t in model.tables
            for row in t.rows
            for cell in row.cells
            for key in cell.paragraph_ids
        }
        done: set[str] = set()
        for p in nodes:
            if p.section_index is None or not 0 <= p.section_index < len(pages):
                return Layout("LAYOUT_SECTION_UNKNOWN")
            page = pages[p.section_index]
            items = page["items"]
            key = p.locator.node_id
            if p.in_table:
                if key not in tables:
                    return Layout("LAYOUT_TABLE_UNSUPPORTED")
                t = tables[key]
                if t.locator.node_id not in done:
                    items.append(_table(t, by_id, page["width"] - page["left"] - page["right"]))
                    done.add(t.locator.node_id)
                continue
            for row in by_id[key]:
                if not items:
                    row["newpage"] = False
                if (
                    row["left"] + row["right"] + max(row["first"], row["hanging"])
                    >= page["width"] - page["left"] - page["right"]
                ):
                    return Layout("LAYOUT_INDENT_UNSUPPORTED")
                items.append(row)
        if len(done) != len(model.tables) or not pages or any(not s["items"] for s in pages):
            return Layout("LAYOUT_INCOMPLETE")
        return _render({"faces": list(faces.values()), "sections": pages}, nodes)
    except _UnavailableError as error:
        return Layout(str(error))


def isolated_span(
    model: StructuralModel,
    warnings: WarningCollector,
    region: list[ParagraphNode],
    following: ParagraphNode,
) -> Layout:
    """Render an independently paginated interval without assigning absolute pages."""
    from dataclasses import replace

    start = region[0]
    boundary = start.effective.on_off.get("pageBreakBefore")
    end = following.effective.on_off.get("pageBreakBefore")
    if not (boundary and boundary.value and end and end.value):
        return Layout("LAYOUT_NO_INDEPENDENT_BOUNDARY")
    index = start.section_index
    if (
        index is None
        or index >= len(model.sections)
        or any(p.section_index != index or p.in_table or p.in_toc for p in region)
        or model.notes
        or any(d.placement != "inline" for d in model.drawings)
    ):
        return Layout("LAYOUT_COMPLEX_REGION")
    ids = {p.locator.node_id for p in region}
    if any(
        any(
            "/".join(d.locator.path[: i + 1]) in ids
            for i, item in enumerate(d.locator.path)
            if item.startswith("p:")
        )
        for d in model.drawings
    ) or any(e.paragraph_node_id is None or e.paragraph_node_id in ids for e in model.equations):
        return Layout("LAYOUT_COMPLEX_REGION")
    return measure_layout(
        replace(
            model,
            sections=(replace(model.sections[index], index=0),),
            paragraphs=tuple(replace(p, section_index=0) for p in region),
            tables=(),
            drawings=(),
            equations=(),
        ),
        warnings,
    )
