"""Opt-in geometry diagnostics. Never feed candidate positions into DOCX facts."""

from __future__ import annotations

import unicodedata
from dataclasses import replace
from typing import Any

from app.docx.model import ParagraphNode, RunNode, StructuralModel
from app.docx.reference_layout import Layout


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
        if s.slot != "cs" and value and all(unicodedata.category(c).startswith("P") for c in value):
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
    for section in data["sections"]:
        items = section["items"]
        for item in items:
            for cell in item.get("cells", ()):
                key = nodes[cell["items"][0]["id"]].locator.node_id
                if key in minimums:
                    cell["minimum"] = minimums[key]
        groups = [items] + [cell["items"] for item in items for cell in item.get("cells", ())]
        for group in groups:
            prev = None
            for row in group:
                if "spans" not in row:
                    prev = None
                    continue
                p = nodes[row["id"]]
                props = p.effective
                if props.line_spacing_mode:
                    row["lineMode"] = props.line_spacing_mode.value
                row["lineValue"] = float(props.line_spacing.value) if props.line_spacing else 1
                if (
                    not p.runs
                    and not row["boxWidth"]
                    and not row.get("overlays")
                    and not row.get("wrap")
                ):
                    if p.hidden_mark and not p.in_table and not row["newpage"]:
                        row["hiddenMark"] = True
                        continue
                    if not row["label"] and p.mark_family and len(p.mark_family) <= 128:
                        row["markFamily"] = p.mark_family
                # A tab alone still consumes one line. Keep its original tab token.
                if row["tabbed"] and all(s and "tab" in s for s in row["spans"]):
                    row["fixedHeight"] = row["leading"] + 0.75 * row["size"]
                    font = next(
                        (
                            s.font_family
                            for r in p.runs
                            if r.visible
                            for s in r.segments
                            if s.font_family
                        ),
                        None,
                    )
                    if font and len(font) <= 128:
                        row["markFamily"] = font
                # Automatic gaps are an experimental body-text assumption.
                if not p.in_table:
                    if props.before_auto and row["before"]:
                        row["before"] = 14
                    if props.after_auto and row["after"]:
                        row["after"] = 14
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
                            prev["after"] = 0
                        if props.contextual_spacing:
                            row["before"] = 0
                prev = row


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
