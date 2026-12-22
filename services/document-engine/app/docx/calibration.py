"""Opt-in geometry diagnostics. Never feed candidate positions into DOCX facts."""

from __future__ import annotations

import unicodedata
from dataclasses import replace
from typing import Any

from app.docx.model import ParagraphNode, RunNode, StructuralModel
from app.docx.reference_layout import Layout, variant


def _rtl_punctuation(run: RunNode) -> RunNode:
    """Use the complex-script face for punctuation in an explicitly RTL script run."""
    rtl = run.effective.on_off.get("rtl")
    face = run.effective.font_for_slot("cs")
    size = run.effective.size_for_slot("cs")
    if not (rtl and rtl.value and face and size and any(s.slot == "cs" for s in run.segments)):
        return run
    offset = 0
    parts = []
    for s in run.segments:
        value = run.text[offset : offset + s.length]
        offset += s.length
        if (
            s.slot != "cs"
            and value.strip(" ")
            and all(c == " " or unicodedata.category(c).startswith("P") for c in value)
        ):
            s = replace(s, slot="cs", font_family=face.value, font_size_points=size.value)
        parts.append(s)
    return replace(run, segments=tuple(parts))


def trial_model(model: StructuralModel) -> StructuralModel:
    return replace(
        model,
        paragraphs=tuple(
            replace(p, runs=tuple(_rtl_punctuation(r) for r in p.runs)) for p in model.paragraphs
        ),
    )


_AUTO_GAP = 14.0


def _section_spacing(
    section: dict[str, Any],
    nodes: list[ParagraphNode],
    prior_gaps: dict[int, float],
    section_count: int,
) -> None:
    items = section["items"]
    if items and "spans" in items[0]:
        start = nodes[items[0]["id"]]
        if (
            start.section_index
            and start.effective.before_auto
            and items[0]["before"]
            and not start.runs
            and not items[0]["label"]
            and not start.hidden_mark
        ):
            # Typst discards weak paragraph space at the top of a page.
            gap = prior_gaps.get(start.section_index - 1)
            if gap is not None and 0 <= gap < _AUTO_GAP:
                section["initialGap"] = _AUTO_GAP - gap
    # A lone page break followed only by the empty section terminator
    # shares the next-page boundary. Preserve both paragraph locators.
    if len(items) >= 3 and "separator" in items[-2] and "reserve" not in items[-2]:
        last = items[-1]
        if (
            "spans" in last
            and not last["newpage"]
            and not last["label"]
            and not last["boxWidth"]
            and not last.get("overlays")
            and not last.get("wrap")
            and not nodes[last["id"]].runs
            and not nodes[last["id"]].hidden_mark
            and (nodes[last["id"]].section_index or 0) + 1 < section_count
        ):
            items[-2]["sectionBoundary"] = True


def _break_metrics(p: ParagraphNode, row: dict[str, Any]) -> None:
    # A standalone leading soft break can carry a different face.
    if (
        len(row["spans"]) > 1
        and row["spans"][0] is None
        and row["spans"].count(None) == 1
        and row["lineValue"] == 1
        and row.get("lineMode", "AUTO") == "AUTO"
        and not row["label"]
        and not row["tabbed"]
        and not row["first"]
        and not row["hanging"]
    ):
        run = next((r for r in p.runs if r.visible and r.text), None)
        if run and run.breaks == ((0, "textWrapping"),) and len(run.text) == 1 and run.segments:
            segment = run.segments[0]
            if (
                segment.font_family
                and segment.font_size_points
                and 4 <= segment.font_size_points <= 96
            ):
                weight, style = variant(run, segment.slot)
                row["leadingBreakFace"] = {
                    "font": segment.font_family,
                    "weight": weight,
                    "style": style,
                    "size": float(segment.font_size_points),
                }
    # A tab alone still consumes one line. Keep its original tab token.
    if row["tabbed"] and all(s and "tab" in s for s in row["spans"]):
        row["fixedHeight"] = row["leading"] + 0.75 * row["size"]
        font = next(
            (s.font_family for r in p.runs if r.visible for s in r.segments if s.font_family),
            None,
        )
        if font and len(font) <= 128:
            row["markFamily"] = font


def _paragraph_spacing(
    group: list[dict[str, Any]], nodes: list[ParagraphNode], *, cell: bool
) -> None:
    prev = None
    for row in group:
        if "spans" not in row:
            prev = None
            continue
        p = nodes[row["id"]]
        props = p.effective
        # Word indents the list body at the tab stop. Typst adds its hanging
        # indent from the block edge, so start the block at the label instead.
        # Keep explicit first lines, floating objects and overhangs untouched.
        side = "right" if row["rtl"] else "left"
        if (
            row["label"]
            and row["label"]["suffix"] == "tab"
            and row["spans"]
            and row["align"] in ("start", "both")
            and not row["first"]
            and 0 < row["hanging"] <= row[side]
            and not row.get("wrap")
            and not row.get("overlays")
            and not row["boxWidth"]
        ):
            row[side] -= row["hanging"]
        if props.line_spacing_mode:
            row["lineMode"] = props.line_spacing_mode.value
        row["lineValue"] = float(props.line_spacing.value) if props.line_spacing else 1
        empty = (
            not p.runs and not row["boxWidth"] and not row.get("overlays") and not row.get("wrap")
        )
        if empty and p.hidden_mark and not p.in_table and not row["newpage"]:
            row["hiddenMark"] = True
            continue
        if p.mark_face and (row["boxWidth"] or (empty and not row["label"])):
            row["markFamily"], row["markSize"], row["markWeight"], row["markStyle"] = p.mark_face
        _break_metrics(p, row)
        # Automatic gaps are an experimental body-text assumption.
        if not p.in_table:
            if props.before_auto and row["before"]:
                row["before"] = _AUTO_GAP
            if props.after_auto and row["after"]:
                row["after"] = _AUTO_GAP
        if prev and not row["newpage"] and not prev["endBreak"] and prev["id"] != row["id"]:
            prior = nodes[prev["id"]]
            same_list = (
                prior.numbering is not None
                and p.numbering is not None
                and props.numbering_id is not None
                and prior.effective.numbering_id == props.numbering_id
                and prior.effective.numbering_level == props.numbering_level
            )
            if same_list and prior.effective.after_auto and props.before_auto:
                prev["after"] = row["before"] = 0
            if prior.style_id == p.style_id:
                if prior.effective.contextual_spacing:
                    if (
                        prior.numbering
                        and not p.runs
                        and props.before_auto
                        and prior.effective.after_auto
                    ):
                        row["before"] = 0
                    prev["after"] = 0
                if props.contextual_spacing:
                    row["before"] = 0
        prev = row
    if cell and group:
        end = group[-1]
        # Weak block spacing disappears at the end of a table cell.
        if end["after"] and not nodes[end["id"]].effective.after_auto:
            end["cellGap"] = end["after"]
            end["after"] = 0


def annotate(data: dict[str, Any], nodes: list[ParagraphNode], model: StructuralModel) -> None:
    """Mark trial rows without deleting blank paragraphs or changing span values."""
    data["calibrate"] = True
    # Only the first cell needs a strut. The tallest cell still wins.
    minimums = {
        row.cells[0].paragraph_ids[0]: row.minimum_twips / 20
        for table in model.tables
        for row in table.rows
        if row.cells
        and row.cells[0].paragraph_ids
        and row.minimum_twips
        and 0 < row.minimum_twips <= 10000
    }
    outer: dict[str, dict[str, float]] = {}
    for table in model.tables:
        if not table.rows:
            continue
        for row, name, width in (
            (table.rows[0], "topRule", table.outer_rules[0]),
            (table.rows[-1], "bottomRule", table.outer_rules[1]),
        ):
            for cell in row.cells:
                if width and cell.paragraph_ids:
                    outer.setdefault(cell.paragraph_ids[0], {})[name] = width / 8
    borderless = {
        k
        for table in model.tables
        for row in table.rows
        for cell in row.cells
        if cell.no_horizontal_edges
        for k in cell.paragraph_ids
    }
    # Use the original section order even when an intervening section is blocked.
    prior_gaps: dict[int, float] = {}
    for para in model.paragraphs:
        if para.section_index is not None and para.revision.visible_in_final:
            spacing = para.effective.spacing_after_points
            prior_gaps[para.section_index] = (
                _AUTO_GAP if para.effective.after_auto else float(spacing.value) if spacing else 0.0
            )
    for section in data["sections"]:
        items = section["items"]
        _section_spacing(section, nodes, prior_gaps, len(model.sections))
        _paragraph_spacing(items, nodes, cell=False)
        for item in items:
            if "cells" in item and all(
                nodes[c["items"][0]["id"]].locator.node_id in borderless for c in item["cells"]
            ):
                item["noHorizontalEdges"] = True
            for cell in item.get("cells", ()):
                key = nodes[cell["items"][0]["id"]].locator.node_id
                if not item.get("noHorizontalEdges"):
                    cell.update(outer.get(key, {}))
                if key in minimums:
                    cell["minimum"] = minimums[key]
                _paragraph_spacing(cell["items"], nodes, cell=True)


def visual_rows(
    data: dict[str, Any], nodes: list[ParagraphNode], *, legacy_bidi: bool
) -> dict[str, int]:
    """Measure fixed boxes separately and resolve legacy bidi body alignment."""
    count = mirrored = 0
    for section in data["sections"]:
        for row in section["items"]:
            count += sum(len(box["items"]) for box in row.get("overlays", ()))
            if (
                legacy_bidi
                and "spans" in row
                and row["rtl"]
                and row["align"] in ("left", "right")
                and not row["boxWidth"]
                and not row.get("overlays")
                and not row.get("wrap")
                and not nodes[row["id"]].in_toc
            ):
                # Legacy w:jc is relative to the leading edge in these paragraphs.
                row["align"] = "right" if row["align"] == "left" else "left"
                mirrored += 1
    return {"textboxParagraphs": count, "mirroredBodyRows": mirrored} if count or mirrored else {}


def reserve_markers(
    data: dict[str, Any],
    nodes: list[ParagraphNode],
    missing: list[dict[str, Any]],
    reservations: list[dict[str, Any]],
) -> bool:
    """Test flow if every unresolved private bullet fits its tab and text line.

    Accept only dedicated top-level labels. Never infer marker ink or convert
    code points. A missing body, table or overlay font blocks the entire probe.
    """
    pending = {id(span) for span in missing}
    eligible = []
    for section in data["sections"]:
        for row in section["items"]:
            label = row.get("label")
            if not label or id(label) not in pending:
                continue
            node = nodes[row["id"]]
            if (
                not node.numbering
                or node.numbering.number_format != "bullet"
                or label["suffix"] != "tab"
                or len(label["value"]) != 1
                or unicodedata.category(label["value"]) != "Co"
                or not 0 < row["hanging"] <= row["right" if row["rtl"] else "left"]
                or row["first"]
                or row["boxWidth"]
                or node.hidden_mark
                or row.get("overlays")
                or row.get("wrap")
                or not row["spans"]
                or not row["spans"][0]
                or not row["spans"][0].get("value", "").strip()
                or any(s and "previewWidth" in s for s in row["spans"])
            ):
                return False
            pending.remove(id(label))
            eligible.append((row, node))
    if pending or not eligible:
        return False
    for row, node in eligible:
        row["reserveMarker"] = True
        reservations.append({"nodeId": node.locator.node_id, "widthPt": row["hanging"]})
    return True


def geometry(nodes: list[ParagraphNode], layout: Layout, *, partial: bool) -> list[dict[str, Any]]:
    origins: dict[int, int] = {}
    result = []
    for node in nodes:
        key = node.locator.node_id
        section = (node.section_index or 0) + 1
        start, end = layout.spans[key]
        record: dict[str, Any] = {
            "nodeId": key,
            "section": section,
            "topPt": layout.top_millipoints[key] / 1000,
        }
        if partial:
            base = origins.setdefault(section, start)
            record.update(relativePage=start - base + 1, relativeEndPage=end - base + 1)
        else:
            record.update(page=start, endPage=end)
        result.append(record)
    return result
