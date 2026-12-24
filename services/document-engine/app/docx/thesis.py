"""Read-only structural evidence. A caption must be linked by adjacency, not proximity."""

from __future__ import annotations

import re
from dataclasses import dataclass

from app.docx.abstracts import _label
from app.docx.fields import caption_kind
from app.docx.model import FieldType, StructuralModel
from app.docx.nodes import NodeLocator, Story
from app.docx.warnings import WarningCode, WarningCollector

INDEXES = {
    "CONTENTS": "tableOfContentsPresent",
    "TABLE": "listOfTablesPresent",
    "FIGURE": "listOfFiguresPresent",
}
_CHAPTER = re.compile(r"^(?:chapter|الفصل)\s+(\d{1,5})(?!\d)")
_CAPTION = re.compile(r"^(table|figure|جدول|شكل)\s*[\[(]?\s*(\d{1,5})[.](\d{1,5})(?![\d.])")
_ARABIC = (
    "الأول",
    "الثاني",
    "الثالث",
    "الرابع",
    "الخامس",
    "السادس",
    "السابع",
    "الثامن",
    "التاسع",
    "العاشر",
)


def _owner(locator: NodeLocator) -> str:
    for i in range(len(locator.path) - 1, -1, -1):
        if locator.path[i].startswith("p:"):
            return "/".join(locator.path[: i + 1])
    return ""


def _chapter(label: str) -> int | None:
    found = _CHAPTER.match(label)
    if found:
        return int(found[1])
    for i, word in enumerate(_ARABIC, 1):
        if label.startswith("الفصل " + word):
            return i
    return None


@dataclass(frozen=True)
class ObjectCheck:
    kind: str
    locator: NodeLocator
    position: str | None
    number_matches: bool | None
    sequence_matches: bool | None = None


@dataclass(frozen=True)
class Thesis:
    flags: dict[str, bool | None]
    counts: dict[str, int | None]
    captions: frozenset[str]
    objects: list[ObjectCheck]
    partial: bool


def describe(model: StructuralModel, warnings: WarningCollector) -> Thesis:
    partial = any(
        warnings.has(code)
        for code in (
            WarningCode.UNSUPPORTED_MARKUP,
            WarningCode.PART_UNREADABLE,
            WarningCode.NODE_ID_TRUNCATED,
            WarningCode.REVISION_MARKUP_PARTIAL,
            WarningCode.STYLE_CYCLE,
            WarningCode.STYLE_PARENT_MISSING,
            WarningCode.STYLE_CHAIN_TOO_DEEP,
        )
    )
    fields = [
        f
        for f in model.fields
        if f.final and f.locator.story == Story.MAIN_DOCUMENT and not f.nested_in_index
    ]
    indexes = {f.index_kind for f in fields if f.field_type == FieldType.TOC}
    flags: dict[str, bool | None] = {
        prop: (
            True
            if kind in indexes
            else None
            if partial or "MIXED" in indexes or "OTHER" in indexes
            else False
        )
        for kind, prop in INDEXES.items()
    }
    sequences = {
        _owner(f.locator): caption_kind(f.sequence_name)
        for f in fields
        if f.field_type == FieldType.SEQ
    }
    pictures = {
        _owner(d.locator): d.locator
        for d in model.drawings
        if d.locator.story == Story.MAIN_DOCUMENT
    }
    tables = {
        t.locator.node_id: t
        for t in model.tables
        if t.story == Story.MAIN_DOCUMENT and t.depth == 0
    }
    blocks: list[tuple[str, NodeLocator, int | None, int | None]] = []
    captions = set()
    chapter = None
    headings = body = references = 0
    seen_tables = set()
    for p in model.paragraphs:
        if p.story != Story.MAIN_DOCUMENT or not p.revision.visible_in_final:
            continue
        key = p.locator.node_id
        if p.in_table:
            table_id = next(
                (
                    "/".join(p.locator.path[: i + 1])
                    for i, part in enumerate(p.locator.path)
                    if part.startswith("tbl:")
                ),
                None,
            )
            if table_id and table_id in tables and table_id not in seen_tables:
                blocks.append(("TABLE", tables[table_id].locator, chapter, None))
                seen_tables.add(table_id)
            continue
        style = (p.style_id or "").casefold().replace(" ", "")
        if (
            p.in_toc
            or (style.startswith("toc") and style[3:].isdigit())
            or style == "tableoffigures"
        ):
            blocks.append(("INDEX", p.locator, None, None))
            continue
        value = p.visible_text.strip()
        if key in pictures:
            blocks.append(("FIGURE", pictures[key], chapter, None))
            continue
        if not value:
            continue
        label = _label(value[:160])
        if p.heading_level is not None:
            headings += 1
            if p.heading_level == 1:
                chapter = _chapter(label)
            blocks.append(("HEADING", p.locator, chapter, None))
            continue
        match = _CAPTION.match(label)
        kind = sequences.get(key)
        if match and (style in {"table", "caption", "figure", "a0", "a1"} or kind):
            printed = "TABLE" if match[1] in {"table", "جدول"} else "FIGURE"
            kind = printed if not kind or kind == printed else "CONFLICT"
        if kind in {"TABLE", "FIGURE"}:
            captions.add(key)
            blocks.append(
                (
                    kind + "_LABEL",
                    p.locator,
                    int(match[2]) if match else None,
                    int(match[3]) if match else None,
                )
            )
            continue
        if style == "bibliography":
            references += 1
        elif style in {"bodytext", "bodyfirst", "bodytextindent"}:
            body += 1
        blocks.append(("OTHER", p.locator, None, None))
    counts: dict[str, int | None] = {
        "thesisHeadingCount": headings,
        "bodyStyleParagraphCount": body,
        "bibliographyStyleParagraphCount": references,
    }
    counts["indexLinkFieldCount"] = sum(
        f.final
        and f.locator.story == Story.MAIN_DOCUMENT
        and f.nested_in_index
        and f.instruction_keyword in {"PAGEREF", "HYPERLINK"}
        for f in model.fields
    )
    counts["cachedIndexParagraphCount"] = sum(
        p.story == Story.MAIN_DOCUMENT
        and p.revision.visible_in_final
        and p.in_toc
        and bool(p.visible_text.strip())
        for p in model.paragraphs
    )
    if partial:
        counts = dict.fromkeys(counts)
    invalid = (
        partial
        or len(seen_tables) != len(tables)
        or len(pictures) != len(model.drawings)
        or len(tables) != len(model.tables)
    )
    objects = []
    ordinal: dict[tuple[str, int | None], int] = {}
    for i, (kind, loc, chapter, _) in enumerate(blocks):
        if kind not in {"TABLE", "FIGURE"}:
            continue
        matches = [
            j for j in (i - 1, i + 1) if 0 <= j < len(blocks) and blocks[j][0] == kind + "_LABEL"
        ]
        position = None
        number_matches = None
        sequence_matches = None
        group = (kind, chapter)
        ordinal[group] = ordinal.get(group, 0) + 1
        if len(matches) == 1:
            j = matches[0]
            other = 2 * j - i
            if not 0 <= other < len(blocks) or blocks[other][0] != kind:
                position = "BEFORE" if j < i else "AFTER"
                if chapter and blocks[j][3] is not None:
                    sequence_matches = blocks[j][3] == ordinal[group]
                number_matches = (
                    blocks[j][2] == chapter if chapter and blocks[j][2] is not None else None
                )
        objects.append(ObjectCheck(kind, loc, position, number_matches, sequence_matches))
    return Thesis(flags, counts, frozenset(captions), objects, invalid)
