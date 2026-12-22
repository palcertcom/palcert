"""Reference pagination from final-view nodes. Never open the DOCX in a renderer."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from app.docx.model import DrawingNode, ParagraphNode, RunNode, StructuralModel, TableNode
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
    # Includes both edges of every split row. Never includes the text.
    geometry_sha256: str | None = None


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


def variant(run: RunNode, slot: str) -> tuple[int, str]:
    suffix = "Cs" if slot == "cs" else ""
    bold = run.effective.toggle("b" + suffix)
    italic = run.effective.toggle("i" + suffix)
    return (700 if bold and bold.value else 400, "italic" if italic and italic.value else "normal")


def _page_separator(p: ParagraphNode) -> bool:
    """Exactly one visible page-break token, with no accompanying text."""
    runs = [r for r in p.runs if r.visible and r.text]
    return (
        len(runs) == 1
        and len(runs[0].text) == 1
        and runs[0].breaks == ((0, "page"),)
        and p.numbering is None
        and not p.in_table
    )


def marker_face(p: ParagraphNode) -> dict[str, Any] | None:
    """The number label uses the paragraph mark and the numbering definition."""
    run = p.marker
    if not run:
        return None
    font = run.font_for_slot("ascii")
    size = run.size_for_slot("ascii")
    if not font or not font.value or len(font.value) > 128 or not size or not 4 <= size.value <= 96:
        return None
    bold, italic = run.toggle("b"), run.toggle("i")
    return {
        "font": font.value,
        "size": float(size.value),
        "weight": 700 if bold and bold.value else 400,
        "style": "italic" if italic and italic.value else "normal",
    }


def _list_label(p: ParagraphNode, counts: dict[int, int]) -> dict[str, Any]:
    n = p.numbering
    face = marker_face(p)
    failure = "LAYOUT_NUMBERING_UNSUPPORTED"
    if (
        not n
        or n.level != 0
        or not n.level_text
        or not face
        or n.start is None
        or n.suffix not in ("tab", "space", "nothing")
    ):
        raise _UnavailableError(failure)
    number = counts.get(n.numbering_id, n.start)
    if not 0 <= number <= 999999:
        raise _UnavailableError(failure)
    counts[n.numbering_id] = number + 1
    if n.number_format == "bullet" and len(n.level_text) == 1:
        label = n.level_text
    elif n.number_format in ("decimal", "lowerLetter", "upperLetter") and n.level_text in (
        "%1",
        "%1.",
        "%1-",
        "%1)",
        "(%1)",
    ):
        if n.number_format == "decimal":
            text = str(number)
        elif 1 <= number <= 26:
            text = chr(ord("a" if n.number_format == "lowerLetter" else "A") + number - 1)
        else:
            raise _UnavailableError(failure)
        label = n.level_text.replace("%1", text)
    else:
        raise _UnavailableError(failure)
    return {**face, "value": label, "suffix": n.suffix}


def _rows(
    p: ParagraphNode,
    index: int,
    faces: dict[tuple[Any, ...], dict[str, Any]],
    box: tuple[float, float] | None = None,
    previews: dict[str, tuple[float, float]] | None = None,
    counts: dict[int, int] | None = None,
) -> list[dict[str, Any]]:
    props = p.effective
    label = None
    if p.numbering is not None:
        if counts is None:
            raise _UnavailableError("LAYOUT_NUMBERING_UNSUPPORTED")
        label = _list_label(p, counts)
        face = {key: label[key] for key in ("font", "size", "weight", "style")}
        faces[(face["font"], face["weight"], face["style"], face["size"])] = face

    def flag(key: str) -> bool:
        v = props.on_off.get(key)
        return bool(v and v.value)

    if _page_separator(p) and not previews:
        if flag("pageBreakBefore"):
            raise _UnavailableError("LAYOUT_BREAK_AMBIGUOUS")
        return [{"id": index, "separator": True, "newpage": False}]
    groups: list[list[Any]] = [[]]
    sizes: list[float] = [label["size"]] if label else []
    tab_count = 0
    for run in p.runs:
        if not run.visible:
            continue
        if previews and run.locator.node_id in previews:
            width, height = previews[run.locator.node_id]
            groups[-1].append({"previewWidth": width, "previewHeight": height})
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
            weight, style = variant(run, seg.slot)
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
                    elif breaks[pos] == "tab":
                        tab_count += 1
                        if (
                            tab_count > 64
                            or len(p.tab_stops) > 64
                            or not 0 < (p.default_tab_twips or 0) <= 40000
                            or any(
                                not 0 < twips <= 40000
                                or align not in ("left", "center", "right", "start", "end")
                                for twips, align in p.tab_stops
                            )
                            or not seg.font_size_points
                        ):
                            raise _UnavailableError("LAYOUT_BREAK_UNSUPPORTED")
                        sizes.append(size)
                        groups[-1].append({"tab": True})
                    elif breaks[pos] in ("cr", "textWrapping"):
                        groups[-1].append(None)
                    else:
                        raise _UnavailableError("LAYOUT_BREAK_UNSUPPORTED")
                start = pos + 1
            offset = stop
    if tab_count and (label or any(s is None for group in groups for s in group)):
        raise _UnavailableError("LAYOUT_BREAK_UNSUPPORTED")
    blank = not p.visible_text and not label
    if blank and p.mark_half_points is not None and 2 <= p.mark_half_points <= 192:
        sizes.append(p.mark_half_points / 2)
    if box and not sizes:
        sizes.append(box[1])
    if not sizes and previews:
        raise _UnavailableError("LAYOUT_COMPLEX_OBJECT")
    if not sizes:
        raise _UnavailableError("LAYOUT_EMPTY_PARAGRAPH")
    size = max(sizes)
    line = props.line_spacing
    mode = props.line_spacing_mode
    multiple = float(line.value) if line else 1
    if mode and mode.value != LineSpacingMode.AUTO:
        if not line or not 1 <= line.value <= 500:
            raise _UnavailableError("LAYOUT_SPACING_UNSUPPORTED")
        multiple = float(line.value) / (1.2 * size)
        if mode.value == LineSpacingMode.AT_LEAST:
            multiple = max(1, multiple)
        elif mode.value != LineSpacingMode.EXACT:
            raise _UnavailableError("LAYOUT_SPACING_UNSUPPORTED")
    if not (1 / 1.2 if mode and mode.value == LineSpacingMode.EXACT else 1) <= multiple <= 4:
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
    if not all(0 <= n <= 500 for n in (before, after, first, hanging)) or not all(
        -72 <= n <= 500 for n in (left, right)
    ):
        raise _UnavailableError("LAYOUT_INDENT_UNSUPPORTED")
    leading_break = len(groups) > 1 and not groups[0]
    trailing_break = len(groups) > 1 and not groups[-1]
    if leading_break:
        groups.pop(0)
    if trailing_break:
        groups.pop()
    if not groups or (label and (len(groups) > 1 or leading_break)):
        raise _UnavailableError("LAYOUT_BREAK_AMBIGUOUS")
    rows = []
    for part, spans in enumerate(groups):
        if not spans and not blank and not label:
            raise _UnavailableError("LAYOUT_BREAK_AMBIGUOUS")
        rows.append(
            {
                "id": index,
                "spans": spans,
                "label": label,
                "tabStep": (p.default_tab_twips or 0) / 20,
                "stops": [[pos / 20, align] for pos, align in p.tab_stops] if tab_count else [],
                "tabbed": bool(tab_count),
                "endBreak": trailing_break and part == len(groups) - 1,
                "leadingBreak": leading_break and not part,
                "fixedHeight": box[1] if box else 1.2 * multiple * size if blank else 0,
                "boxWidth": box[0] if box else 0,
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
                "newpage": bool(part or leading_break or flag("pageBreakBefore")),
            }
        )
        # Typst leading applies only *between* wrapped lines. An exact Word
        # line box also applies to a lone line and to the last line. Keep the
        # baseline tied to the face size and allocate the remainder below it.
        # The scoped font trial replaces both edges using measured ascenders.
        if mode and mode.value == LineSpacingMode.EXACT and line and not blank and not box:
            height = float(line.value)
            ascent = min(size, height)
            rows[-1].update(up=ascent, down=height - ascent)
    return rows


def _table(
    table: TableNode,
    by_id: dict[str, list[dict[str, Any]]],
    available: float,
    margins: tuple[float, float] = (0, 0),
) -> dict[str, Any]:
    """Resolve the logical grid once. Percentages are fiftieths of one percent."""
    error = "LAYOUT_TABLE_UNSUPPORTED"
    n = table.column_count
    if not 1 <= n <= 128 or table.floating or table.conditional_formatting_unresolved:
        raise _UnavailableError(error)
    if table.grid and (len(table.grid) != n or any(not 0 < w <= 40000 for w in table.grid)):
        raise _UnavailableError(error)
    kind, value = table.width_type, table.width_twips
    if kind == "pct" and value and 0 < value <= 5000:
        target = available * value / 5000
    elif kind == "dxa" and value and 0 < value <= 40000:
        target = value / 20
    elif kind in (None, "auto") and not value:
        target = None
    else:
        raise _UnavailableError(error)
    if target and target > available + sum(margins) + 0.000001:
        raise _UnavailableError(error)
    # A complete unmerged row supplies the actual column proportions. A
    # merged row must agree with the sum of the columns it covers.
    base = next(
        (r for r in table.rows if len(r.cells) == n and all(c.grid_span == 1 for c in r.cells)),
        None,
    )
    if base is None:
        raise _UnavailableError(error)
    units = {c.width_type for r in table.rows for c in r.cells}
    if units not in ({"pct"}, {"dxa"}):
        raise _UnavailableError(error)
    percentage = "pct" in units
    raw = [c.width_twips or 0 for c in base.cells]
    total = sum(raw)
    if any(not 0 < w <= 40000 for w in raw):
        raise _UnavailableError(error)
    if percentage:
        if not target or abs(total - 5000) > 1:
            raise _UnavailableError(error)
        widths = [target * w / total for w in raw]
    else:
        if total > round((available + sum(margins)) * 20) or (
            target and abs(total - target * 20) > 1
        ):
            raise _UnavailableError(error)
        widths = [w / 20 for w in raw]
    if min(widths) < 18:
        raise _UnavailableError(error)
    cells = []
    for row in table.rows:
        start = 0
        for cell in row.cells:
            end = start + cell.grid_span
            if (
                not start < end <= n
                or cell.vertical_merge
                or not cell.width_twips
                or abs(sum(raw[start:end]) - cell.width_twips) > (1 if percentage else 0)
            ):
                raise _UnavailableError(error)
            inner = sum(widths[start:end]) - 6
            items = []
            for key in cell.paragraph_ids:
                parts = by_id.get(key, [])
                if len(parts) != 1 or parts[0]["newpage"] or parts[0]["endBreak"]:
                    raise _UnavailableError(error)
                part = parts[0]
                if (
                    min(part["left"], part["right"]) < 0
                    or part["boxWidth"]
                    + part["left"]
                    + part["right"]
                    + max(part["first"], part["hanging"])
                    > inner
                ):
                    raise _UnavailableError(error)
                items.append(part)
            if not items:
                raise _UnavailableError(error)
            cells.append({"span": cell.grid_span, "items": items})
            start = end
        if start != n:
            raise _UnavailableError(error)
    width = sum(widths)
    if table.indent_twips is None or abs(table.indent_twips) > 40000:
        raise _UnavailableError(error)
    indent = table.indent_twips / 20
    align = table.alignment or "start"
    if align == "center":
        x = (available - width) / 2
    elif align in ("start", "end", "left", "right"):
        to_right = (
            align == "right"
            or (align == "start" and table.rtl)
            or (align == "end" and not table.rtl)
        )
        x = available - width - indent if to_right else indent
    else:
        raise _UnavailableError(error)
    if x < -margins[0] - 0.000001 or x + width > available + margins[1] + 0.000001:
        raise _UnavailableError(error)
    return {
        "newpage": False,
        "widths": widths,
        "cells": cells,
        "rtl": table.rtl,
        "x": x,
        "tail": available - x - width,
    }


def _attach_anchors(
    model: StructuralModel,
    nodes: list[ParagraphNode],
    by_id: dict[str, list[dict[str, Any]]],
    pages: list[dict[str, Any]],
    faces: dict[tuple[Any, ...], dict[str, Any]],
) -> None:
    """Bind fixed text flows and square exclusions to their exact drawing owner."""
    error = "LAYOUT_COMPLEX_OBJECT"
    parents = {p.locator.node_id: p for p in nodes}
    contents = {p.locator.node_id: p for p in model.paragraphs_in(Story.TEXTBOX)}
    stories: dict[str, tuple[str, ...]] = {}
    for story in model.stories:
        if story.story != Story.TEXTBOX:
            continue
        if not story.drawing_owner or story.drawing_owner in stories or not story.paragraph_ids:
            raise _UnavailableError(error)
        stories[story.drawing_owner] = story.paragraph_ids
    if sum(d.anchor is not None for d in model.drawings) > 64:
        raise _UnavailableError("LAYOUT_LIMIT")
    for drawing in model.drawings:
        a = drawing.anchor
        if a is None:
            continue
        owner = _drawing_parent(drawing)
        if (
            not owner
            or owner not in parents
            or len(by_id[owner]) != 1
            or not drawing.width_emu
            or not drawing.height_emu
        ):
            raise _UnavailableError(error)
        parent = parents[owner]
        if not any(r.visible and drawing.locator.path[:-1] == r.locator.path for r in parent.runs):
            raise _UnavailableError(error)
        idx = parent.section_index
        if idx is None or not 0 <= idx < len(pages) or parent.in_table or parent.in_toc:
            raise _UnavailableError(error)
        page = pages[idx]
        row = by_id[owner][0]
        x, y, w, h = (v / 12700 for v in (a.x, a.y, drawing.width_emu, drawing.height_emu))
        if (
            x < -page["left"]
            or x + w > page["width"] - page["left"]
            or y < -page["top"]
            or y + h > page["height"] - page["top"]
        ):
            raise _UnavailableError("LAYOUT_GEOMETRY_UNKNOWN")
        if a.insets is not None:
            keys = stories.pop(drawing.locator.node_id, None)
            lft, top, right, bottom = (v / 12700 for v in a.insets)
            if not keys or "separator" in row or lft + right >= w or top + bottom >= h:
                raise _UnavailableError(error)
            items: list[dict[str, Any]] = []
            previous: ParagraphNode | None = None
            for key in keys:
                p = contents.pop(key, None)
                if not p or p.in_table or p.in_toc or not p.revision.visible_in_final:
                    raise _UnavailableError(error)
                parts = _rows(p, -1, faces)
                if (
                    len(parts) != 1
                    or parts[0]["newpage"]
                    or parts[0].get("separator")
                    or parts[0]["endBreak"]
                ):
                    raise _UnavailableError(error)
                part = parts[0]
                if (
                    part["left"] + part["right"] + max(part["first"], part["hanging"])
                    >= w - lft - right
                ):
                    raise _UnavailableError(error)
                # Floating text has no body node index. Preserve its own spacing
                # for the opt-in line-box calculation instead of reading nodes[-1].
                props = p.effective
                if props.line_spacing_mode:
                    part["lineMode"] = props.line_spacing_mode.value
                part["lineValue"] = float(props.line_spacing.value) if props.line_spacing else 1
                if previous and previous.style_id == p.style_id:
                    if previous.effective.contextual_spacing:
                        items[-1]["omitAfter"] = True
                    if props.contextual_spacing:
                        part["omitBefore"] = True
                previous = p
                items.append(part)
            row.setdefault("overlays", []).append(
                {
                    "x": x,
                    "y": y,
                    "width": w,
                    "height": h,
                    "l": lft,
                    "t": top,
                    "r": right,
                    "b": bottom,
                    "items": items,
                }
            )
        else:
            if "wrap" in row or "reserve" in row:
                raise _UnavailableError("LAYOUT_WRAP_UNRESOLVED")
            dl, dt, dr, db = (v / 12700 for v in a.distances)
            if "separator" in row:
                reserve = y + h + db
                if not 0 < reserve <= page["height"] - page["top"] - page["bottom"]:
                    raise _UnavailableError("LAYOUT_GEOMETRY_UNKNOWN")
                row["reserve"] = reserve
            else:
                row["wrap"] = {
                    "x0": x - dl,
                    "x1": x + w + dr,
                    "y0": y - dt,
                    "y1": y + h + db,
                    "side": a.wrap,
                }
    if contents or stories:
        raise _UnavailableError(error)


def _render(
    data: dict[str, Any], nodes: list[ParagraphNode], trial_fonts: Path | None = None
) -> Layout:
    payload = json.dumps(data, ensure_ascii=False).encode()
    if len(payload) > 4_000_000:
        return Layout("LAYOUT_LIMIT")
    worker = Path(__file__).with_name("layout_worker.py")
    try:
        # Fixed local executable and template. No arguments, paths or executable
        # code originate in the document. Suppress diagnostics containing text.
        proc = subprocess.run(  # noqa: S603
            [sys.executable, str(worker)] + ([str(trial_fonts)] if trial_fonts else []),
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
        digest = hashlib.sha256(
            json.dumps([count, marks], sort_keys=True, allow_nan=False).encode()
        ).hexdigest()
        return Layout("REFERENCE_V1", count, spans, tops, digest)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        return Layout("LAYOUT_WORKER_UNAVAILABLE")


def _simple_footers(model: StructuralModel) -> bool:
    """Only empty or short PAGE furniture in the reserved bottom margin.

    REFERENCE_V1 never expands the body to fit footer content. Do not use
    cached fields to determine the printed number or its sequence.
    """
    refs = {f.relationship_id for section in model.sections for f in section.footers}
    if not refs:
        return True
    if any(
        s.footers
        and (
            s.page_setup.footer_distance_twips is None
            or s.page_setup.footer_distance_twips < 0
            or (s.page_setup.margin_bottom_twips or 0) - s.page_setup.footer_distance_twips < 720
        )
        for s in model.sections
    ):
        return False
    stories = [s for s in model.stories if s.story == Story.FOOTER]
    if refs - {s.reference for s in stories} or any(len(s.paragraph_ids) > 2 for s in stories):
        return False
    fields = [f for f in model.fields if f.locator.story == Story.FOOTER]
    if any(f.instruction_keyword != "PAGE" or not f.final for f in fields):
        return False
    owners = {"/".join(f.locator.path[:-1]) for f in fields}
    if len(owners) != len(fields):
        return False
    if any(sum(key in owners for key in story.paragraph_ids) > 1 for story in stories):
        return False
    for p in model.paragraphs_in(Story.FOOTER):
        if p.in_table or p.numbering or any(r.breaks for r in p.runs):
            return False
        label = p.visible_text.strip().strip("\u200c")
        if label and (
            p.locator.node_id not in owners
            or len(p.visible_text) > 12
            or not (
                label.isdecimal()
                or all(c in "IVXLCDMivxlcdm" for c in label)
                or (len(label) == 1 and label.isalpha())
            )
        ):
            return False
        if any(
            not seg.font_size_points or seg.font_size_points > 18
            for r in p.runs
            for seg in r.segments
        ):
            return False
    return True


def _drawing_parent(drawing: DrawingNode) -> str | None:
    if drawing.locator.story != Story.MAIN_DOCUMENT:
        return None
    return next(
        (
            "/".join(drawing.locator.path[: i + 1])
            for i, item in enumerate(drawing.locator.path)
            if item.startswith("p:")
        ),
        None,
    )


def _inline_boxes(
    model: StructuralModel, nodes: list[ParagraphNode]
) -> dict[str, tuple[float, float]]:
    """Only a single standalone inline drawing. Never load media or follow links."""
    parents = {p.locator.node_id: p for p in nodes}
    boxes: dict[str, tuple[float, float]] = {}
    for d in model.drawings:
        key = _drawing_parent(d)
        if (
            (d.no_wrap or d.anchor is not None)
            and key in parents
            and d.width_emu
            and d.height_emu
            and 0 < d.width_emu <= 25_400_000
            and 0 < d.height_emu <= 25_400_000
        ):
            continue
        if (
            not key
            or key not in parents
            or key in boxes
            or d.placement != "inline"
            or not d.width_emu
            or not d.height_emu
            or not 0 < d.width_emu <= 25_400_000
            or not 0 < d.height_emu <= 25_400_000
        ):
            raise _UnavailableError("LAYOUT_COMPLEX_OBJECT")
        p = parents[key]
        if (
            p.visible_text
            or p.in_toc
            or p.numbering
            or not any(r.visible and d.locator.path[:-1] == r.locator.path for r in p.runs)
        ):
            raise _UnavailableError("LAYOUT_COMPLEX_OBJECT")
        boxes[key] = (d.width_emu / 12700, d.height_emu / 12700)
    return boxes


def _equation_previews(
    model: StructuralModel, nodes: list[ParagraphNode]
) -> dict[str, dict[str, tuple[float, float]]]:
    if not model.equations:
        return {}
    owners = {
        r.locator.node_id: p.locator.node_id
        for p in nodes
        if not p.in_table and not p.in_toc
        for r in p.runs
        if r.visible and not r.text
    }
    result: dict[str, dict[str, tuple[float, float]]] = {}
    for eq in model.equations:
        run_id = "/".join(eq.locator.path[:-1])
        key = eq.paragraph_node_id
        if (
            not key
            or owners.get(run_id) != key
            or eq.display
            or not eq.preview_points
            or not eq.preview_available
            or run_id in result.get(key, {})
        ):
            raise _UnavailableError("LAYOUT_COMPLEX_OBJECT")
        result.setdefault(key, {})[run_id] = eq.preview_points
    return result


def layout_features(model: StructuralModel) -> dict[str, int]:
    """Structural context for diagnosis only. None of these counts is pagination."""
    return {
        "sections": len(model.sections),
        "tables": len(model.tables),
        "conditionalTables": sum(t.conditional_formatting_unresolved for t in model.tables),
        "drawings": len(model.drawings),
        "equations": len(model.equations),
        "equationExtents": sum(e.preview_points is not None for e in model.equations),
        "nonWrappingAnchors": sum(d.no_wrap for d in model.drawings),
        "wrappingOrUnknownAnchors": sum(
            d.placement == "anchor" and not d.no_wrap for d in model.drawings
        ),
        "textboxParagraphs": len(model.paragraphs_in(Story.TEXTBOX)),
        "footerParagraphs": len(model.paragraphs_in(Story.FOOTER)),
        "bodyPageBreaks": sum(
            kind == "page"
            for p in model.paragraphs_in(Story.MAIN_DOCUMENT)
            if p.revision.visible_in_final
            for r in p.runs
            if r.visible
            for _, kind in r.breaks
        ),
    }


def measure_layout(
    model: StructuralModel, warnings: WarningCollector, *, trial_fonts: Path | None = None
) -> Layout:
    """Only the explicit, bounded single-column profile can supply page evidence."""
    return prepare_layout(model, warnings, lambda data, nodes: _render(data, nodes, trial_fonts))


def prepare_layout(
    model: StructuralModel,
    warnings: WarningCollector,
    render: Callable[[dict[str, Any], list[ParagraphNode]], Layout],
) -> Layout:
    """Share preparation across strict and scoped trials, never the resulting evidence."""
    if model.tables and warnings.has(WarningCode.TABLE_STYLE_CONDITIONAL_IGNORED):
        return Layout("LAYOUT_TABLE_UNSUPPORTED")
    if warnings.suppressed or any(
        warnings.has(code)
        for code in (
            WarningCode.UNSUPPORTED_MARKUP,
            WarningCode.PART_UNREADABLE,
            WarningCode.NODE_ID_TRUNCATED,
            WarningCode.STYLE_CYCLE,
            WarningCode.STYLE_PARENT_MISSING,
            WarningCode.REVISION_MARKUP_PARTIAL,
            WarningCode.STYLE_CHAIN_TOO_DEEP,
            WarningCode.RELATIONSHIP_TARGET_MISSING,
            WarningCode.ALTERNATE_TEXTBOX_CONTENT_UNRESOLVED,
            WarningCode.ALTERNATE_DRAWING_PLACEMENT_UNRESOLVED,
            WarningCode.NUMBERING_REFERENCE_MISSING,
            WarningCode.NUMBERING_PART_MISSING,
        )
    ):
        return Layout("LAYOUT_INCOMPLETE")
    if (
        any(n.note_type not in {"separator", "continuationSeparator"} for n in model.notes)
        or model.mirror_margins
        or any(t.depth or t.story != Story.MAIN_DOCUMENT for t in model.tables)
        or any(s.headers for s in model.sections)
        or not _simple_footers(model)
    ):
        return Layout("LAYOUT_COMPLEX_OBJECT")
    nodes = [
        p
        for p in model.paragraphs
        if p.story == Story.MAIN_DOCUMENT and p.revision.visible_in_final
    ]
    box_nodes = model.paragraphs_in(Story.TEXTBOX)
    if (
        not nodes
        or len(nodes) + len(box_nodes) > 4000
        or len(model.sections) > 64
        or sum(len(r.text) for p in (*nodes, *box_nodes) for r in p.runs) > 180000
    ):
        return Layout("LAYOUT_LIMIT")
    try:
        pages = [_setup(s.page_setup) for s in model.sections]
        faces: dict[tuple[Any, ...], dict[str, Any]] = {}
        boxes = _inline_boxes(model, nodes)
        previews = _equation_previews(model, nodes)
        if boxes.keys() & previews.keys():
            return Layout("LAYOUT_COMPLEX_OBJECT")
        counts: dict[int, int] = {}
        by_id = {
            p.locator.node_id: _rows(
                p, i, faces, boxes.get(p.locator.node_id), previews.get(p.locator.node_id), counts
            )
            for i, p in enumerate(nodes)
        }
        _attach_anchors(model, nodes, by_id, pages, faces)
        if not 1 <= len(faces) <= 64:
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
                    items.append(
                        _table(
                            t,
                            by_id,
                            page["width"] - page["left"] - page["right"],
                            (page["left"], page["right"]),
                        )
                    )
                    done.add(t.locator.node_id)
                continue
            for row in by_id[key]:
                if "separator" in row:
                    items.append(row)
                    continue
                if not items and not row["leadingBreak"]:
                    row["newpage"] = False
                if row["left"] < -page["left"] or row["right"] < -page["right"]:
                    return Layout("LAYOUT_INDENT_UNSUPPORTED")
                if any(
                    w
                    > page["width"]
                    - page["left"]
                    - page["right"]
                    - row["left"]
                    - row["right"]
                    - max(row["first"], row["hanging"])
                    or h > page["height"] - page["top"] - page["bottom"]
                    for w, h in previews.get(key, {}).values()
                ):
                    return Layout("LAYOUT_GEOMETRY_UNKNOWN")
                if (
                    row["left"] + row["right"] + max(row["first"], row["hanging"])
                    >= page["width"] - page["left"] - page["right"]
                ):
                    return Layout("LAYOUT_INDENT_UNSUPPORTED")
                if row["boxWidth"]:
                    # A standalone drawing may extend into a margin, never past the sheet.
                    start = page["left"] + row["left"]
                    stop = page["width"] - page["right"] - row["right"]
                    extra = max(row["first"], row["hanging"])
                    if row["align"] == "center":
                        x = (start + stop - row["boxWidth"]) / 2
                    elif row["align"] == "right" or (
                        row["rtl"] and row["align"] in ("both", "start")
                    ):
                        x = stop - extra - row["boxWidth"]
                    else:
                        x = start + extra
                    if x < 0 or x + row["boxWidth"] > page["width"]:
                        return Layout("LAYOUT_GEOMETRY_UNKNOWN")
                if (
                    row["fixedHeight"] + row["before"] + row["after"]
                    > page["height"] - page["top"] - page["bottom"]
                ):
                    return Layout("LAYOUT_GEOMETRY_UNKNOWN")
                items.append(row)
        if len(done) != len(model.tables) or not pages or any(not s["items"] for s in pages):
            return Layout("LAYOUT_INCOMPLETE")
        return render({"faces": list(faces.values()), "sections": pages}, nodes)
    except _UnavailableError as error:
        return Layout(str(error))


def isolated_span(
    model: StructuralModel,
    warnings: WarningCollector,
    region: list[ParagraphNode],
    following: ParagraphNode,
    previous: ParagraphNode | None,
) -> Layout:
    """Render an independently paginated interval without assigning absolute pages."""
    start = region[0]
    boundary = start.effective.on_off.get("pageBreakBefore")
    end = following.effective.on_off.get("pageBreakBefore")
    starts_after_break = previous is not None and not previous.in_toc and _page_separator(previous)
    ends_at_break = _page_separator(region[-1])
    if not (
        (starts_after_break or (boundary and boundary.value))
        and (ends_at_break or (end and end.value))
    ):
        return Layout("LAYOUT_NO_INDEPENDENT_BOUNDARY")
    index = start.section_index
    if (
        index is None
        or index >= len(model.sections)
        or any(p.section_index != index or p.in_table or p.in_toc or p.numbering for p in region)
        or any(n.note_type not in {"separator", "continuationSeparator"} for n in model.notes)
        or not _simple_footers(model)
    ):
        return Layout("LAYOUT_COMPLEX_REGION")
    ids = {p.locator.node_id for p in region}
    if previous and starts_after_break:
        ids.add(previous.locator.node_id)
    # A cover drawing can be on another, independently bounded page. Never
    # drop objects inside the region, in repeating stories or without a known
    # anchor. Conditional table styling remains blocking inside any table.
    for drawing in model.drawings:
        owner = _drawing_parent(drawing)
        if (
            previous
            and starts_after_break
            and owner == previous.locator.node_id
            and drawing.anchor
            and drawing.anchor.wrap != "none"
        ):
            # Nothing flows across this explicit break from a single-page image.
            continue
        if not owner or owner in ids:
            return Layout("LAYOUT_COMPLEX_REGION")
    if any(
        e.locator.story != Story.MAIN_DOCUMENT
        or not e.paragraph_node_id
        or e.paragraph_node_id in ids
        for e in model.equations
    ):
        return Layout("LAYOUT_COMPLEX_REGION")
    if ends_at_break:
        region = region[:-1]
    return measure_layout(
        replace(
            model,
            sections=(replace(model.sections[index], index=0),),
            paragraphs=tuple(replace(p, section_index=0) for p in region),
            stories=tuple(s for s in model.stories if s.story != Story.TEXTBOX),
            tables=(),
            drawings=(),
            equations=(),
        ),
        warnings,
    )
