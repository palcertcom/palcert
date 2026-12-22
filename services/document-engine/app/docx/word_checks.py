"""Opt-in Word evidence. Never interpret saved Word page counts as layout."""

from __future__ import annotations

import re
from typing import TYPE_CHECKING

from app.docx.model import ParagraphNode, StructuralModel
from app.docx.nodes import Story
from app.docx.reference_layout import Layout
from app.docx.thesis import _owner

if TYPE_CHECKING:
    from app.docx.document import ReadResult

BODY = {
    key: "body" + key[0].upper() + key[1:]
    for key in (
        "paragraphAlignment",
        "fontFamily",
        "fontSize",
        "language",
        "languageComplexScript",
        "spacingBefore",
        "spacingAfter",
        "lineSpacing",
        "lineSpacingMode",
        "textColor",
        "underline",
    )
}
BASE = {v: k for k, v in BODY.items()}
FLAGS = (
    "referenceThirdPageBlank",
    "referenceNumberingContinuous",
    "indexBookmarksResolved",
    "referenceIndexPagesMatch",
    "referenceChaptersStartPage",
)


def regions(model: StructuralModel, captions: frozenset[str]) -> dict[str, str]:
    """Respect paragraph boundaries. SmartFix can expand a run to its entire paragraph."""
    protected = {_owner(n.locator) for n in model.drawings}
    protected.update(_owner(f.locator) for f in model.fields)
    protected.update(_owner(e.locator) for e in model.equations)
    protected.update(eq.paragraph_node_id for eq in model.equations if eq.paragraph_node_id)
    found = {}
    active = False
    for p in model.paragraphs:
        key = p.locator.node_id
        if p.story != Story.MAIN_DOCUMENT or not p.revision.visible_in_final or p.in_toc:
            continue
        style = (p.style_id or "").casefold().replace(" ", "")
        text = p.visible_text.strip()
        if p.heading_level == 1 and not p.in_table:
            active = bool(
                re.match(
                    r"^(chapter\s+(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)\b|introduction\b|الفصل\s|المقدمة)",
                    text[:80],
                    re.I,
                )
            )
        if (
            not text
            or p.heading_level
            or key in captions
            or p.numbering
            or style.startswith(("toc", "tableoffigures", "bibliography", "caption"))
        ):
            continue
        if key in protected or any(
            (seg.font_family or "").casefold()
            in (
                "cambria math",
                "symbol",
                "wingdings",
                "simplified arabic",
                "kfgqpc uthmanic script hafs",
            )
            for run in p.runs
            for seg in run.segments
        ):
            continue
        if p.in_table:
            found[key] = "cell"
        elif (
            style in ("bodytext", "bodyfirst", "bodytextindent")
            or (active and style in ("", "normal"))
        ) and not re.search(r"[\u0600-\u06ff\u0750-\u077f\ufb50-\ufdff\ufe70-\ufeff]", text):
            found[key] = "body"
    return found


def _roman(n: int) -> str:
    if not 1 <= n <= 3999:
        return ""
    out = ""
    for size, letter in (
        (1000, "M"),
        (900, "CM"),
        (500, "D"),
        (400, "CD"),
        (100, "C"),
        (90, "XC"),
        (50, "L"),
        (40, "XL"),
        (10, "X"),
        (9, "IX"),
        (5, "V"),
        (4, "IV"),
        (1, "I"),
    ):
        count, n = divmod(n, size)
        out += count * letter
    return out


def _numbering(
    model: StructuralModel, layout: Layout, ps: list[ParagraphNode]
) -> tuple[dict[int, str], bool | None]:
    # Accept only unambiguous section boundaries and a single PAGE footer.
    if not layout.pages:
        return {}, None
    start: dict[int, int] = {}
    for p in ps:
        span = layout.spans.get(p.locator.node_id)
        if span and p.section_index is not None:
            start.setdefault(p.section_index, span[0])
    if len(start) != len(model.sections) or start.get(0) != 1:
        return {}, None
    page_fields = {
        _owner(f.locator)
        for f in model.fields
        if f.final and f.instruction_keyword == "PAGE" and f.locator.story == Story.FOOTER
    }
    refs = {
        s.reference
        for s in model.stories
        if s.story == Story.FOOTER and page_fields.intersection(s.paragraph_ids)
    }
    labels: dict[int, str] = {}
    previous = 0
    style = "decimal"
    continuous = True
    decimal = False
    for i, section in enumerate(model.sections):
        setup = section.page_setup
        first = start[i]
        stop = start.get(i + 1, layout.pages + 1)
        if (
            first >= stop
            or setup.title_page
            or any(f.reference_type != "default" for f in section.footers)
        ):
            return {}, None
        if not section.footers:
            if labels:
                return {}, None
            previous += stop - first
            continue
        if section.footer_for("default") not in refs:
            return {}, None
        fmt = setup.number_format or style
        if fmt not in ("decimal", "upperRoman") or setup.number_unsupported:
            return {}, None
        number = setup.number_start if setup.number_start is not None else previous + 1
        if number < 1 or number > 100000:
            return {}, None
        if (not labels or fmt != style) and number != 1:
            continuous = False
        if labels and fmt == style and number != previous + 1:
            continuous = False
        if decimal and fmt != "decimal":
            continuous = False
        decimal |= fmt == "decimal"
        style = fmt
        for page in range(first, stop):
            label = str(number) if fmt == "decimal" else _roman(number)
            if not label:
                return {}, None
            labels[page] = label
            previous = number
            number += 1
    if not labels:
        return {}, None
    for p in ps:
        if (
            p.visible_text.strip().casefold() in ("abstract", "introduction")
            and not p.in_toc
            and not p.in_table
        ):
            span = layout.spans.get(p.locator.node_id)
            if not span:
                return {}, None
            if labels.get(span[0]) != (
                "I" if p.visible_text.strip().casefold() == "abstract" else "1"
            ):
                continuous = False
    return labels, continuous and decimal


def inspect_word(doc: ReadResult, layout: Layout) -> dict[str, bool | None]:
    model = doc.model
    ps = [p for p in model.paragraphs_in(Story.MAIN_DOCUMENT) if p.revision.visible_in_final]
    result: dict[str, bool | None] = dict.fromkeys(FLAGS)
    labels, sequence = _numbering(model, layout, ps)
    result["referenceNumberingContinuous"] = sequence
    if layout.pages:
        third: bool | None = layout.pages >= 3
        third_sections = {
            p.section_index
            for p in ps
            if p.locator.node_id in layout.spans
            and layout.spans[p.locator.node_id][0] <= 3 <= layout.spans[p.locator.node_id][1]
        }
        # Objects elsewhere must not suppress a clean page. A floating
        # anchor can paint a different page and remains ambiguous.
        objects = {_owner(d.locator) for d in model.drawings}
        objects.update(eq.paragraph_node_id for eq in model.equations if eq.paragraph_node_id)
        floating = any(d.placement != "inline" for d in model.drawings)
        if third and (
            floating
            or model.notes
            or any(
                k not in layout.spans or layout.spans[k][0] <= 3 <= layout.spans[k][1]
                for k in objects
            )
            or any(
                p.in_table
                and (
                    p.locator.node_id not in layout.spans
                    or layout.spans[p.locator.node_id][0] <= 3 <= layout.spans[p.locator.node_id][1]
                )
                for p in ps
            )
            or any(
                s.headers or s.footers
                for i, s in enumerate(model.sections)
                if not third_sections or i in third_sections
            )
        ):
            third = None
        if 3 in labels:
            third = False
        previous = 0
        chapters: list[bool] = []
        for p in ps:
            span = layout.spans.get(p.locator.node_id)
            if not (p.visible_text.strip() or p.in_table or p.locator.node_id in objects):
                continue
            if not span or span[0] != span[1]:
                if third and (not span or span[0] <= 3 <= span[1]):
                    third = None
            elif span[0] == 3 and p.visible_text.strip():
                third = False
            if (
                p.heading_level == 1
                and re.match(r"^(chapter\b|الفصل\s)", p.visible_text.strip()[:64], re.I)
                and span
            ):
                chapters.append(previous < span[0])
            if span:
                previous = span[1]
        result["referenceThirdPageBlank"] = third
        if chapters and not floating:
            result["referenceChaptersStartPage"] = all(chapters)
    q = doc.context.namespaces.qn
    elements = doc.context.elements or {}
    marks: dict[str, str | None] = {}
    rows: list[tuple[str, str]] = []
    incomplete = False
    broken = False
    for p in ps:
        key = p.locator.node_id
        if key not in elements:
            incomplete = True
            continue
        node = elements[key][1]
        if not p.in_toc:
            for m in node.findall(q("w:bookmarkStart")):
                name = m.get(q("w:name"), "")
                if name:
                    marks[name] = key if name not in marks else None
            continue
        if not p.visible_text.strip():
            continue
        links = node.findall(q("w:hyperlink"))
        if len(links) != 1 or q("r:id") in links[0].attrib:
            incomplete = True
            continue
        anchor = links[0].get(q("w:anchor"), "")
        code = "".join(t.text or "" for t in links[0].iter(q("w:instrText"))).split()
        if (
            len(code) < 2
            or code[0].upper() != "PAGEREF"
            or any(switch.casefold() not in (r"\h", r"\*", "mergeformat") for switch in code[2:])
        ):
            incomplete = True
            continue
        if not anchor or code[1].strip('"') != anchor:
            broken = True
            continue
        label = re.search(r"(?:^|\s|[.])([0-9]{1,6}|[IVXLCDM]{1,16})$", p.visible_text.strip())
        rows.append((anchor, label[1] if label else ""))
    if broken or (not incomplete and any(not marks.get(a) for a, _ in rows)):
        result["indexBookmarksResolved"] = False
    elif rows and not incomplete:
        result["indexBookmarksResolved"] = True
        checks = []
        for a, printed in rows:
            target = layout.spans.get(marks[a] or "")
            if not printed or not target or target[0] != target[1] or target[0] not in labels:
                return result
            checks.append(printed == labels[target[0]])
        result["referenceIndexPagesMatch"] = all(checks)
    return result
