"""Turning the structural model into a Phase 4 ``DocumentFactSet`` (§14, §73, §83-§86).

This is the boundary. Everything before it is OOXML; everything after it is
the rule engine's vocabulary, and the engine must never need to know which
one produced the facts.

Four rules shape what comes out.

**Facts are formatting, not content** (§73). A fact carries a value and a
location. It does not carry the paragraph's text: a STRING fact per paragraph
would turn the fact set into a copy of the document and put user content in
front of every rule that never asked for it.

**One fact per distinct value per paragraph.** A paragraph whose runs are all
12 pt produces one ``fontSize`` fact; a paragraph with a 12 pt run and a 14 pt
run produces two, located at the first run of each. That is what makes "every
body paragraph is 12 pt" evaluate correctly while keeping the fact count
proportional to the formatting actually present rather than to the number of
runs.

**Stories keep their own element types.** A header paragraph is
``ELEMENT/HEADER``, a footnote paragraph is ``ELEMENT/FOOTNOTE``, a text box
is ``ELEMENT/TEXTBOX``. Filing them all under ``PARAGRAPH`` would make a rule
about body text fail because of a page number in a footer (§22).

**Coverage is declared deliberately** (§83). ``PAGE`` is always UNAVAILABLE,
because rendered pagination is not in the file. A domain touched by an
unresolved theme reference, a style cycle or unresolved table-style
conditional formatting is PARTIAL. Nothing is COMPLETE by default.
"""

from __future__ import annotations

from dataclasses import dataclass
from fractions import Fraction
from typing import Any

from app.docx.abstracts import measure_abstracts
from app.docx.catalogue import is_documented
from app.docx.citations.projector import citation_coverage_entries, project_citation_facts
from app.docx.document import ReadResult
from app.docx.limits import AnalyzerLimits, ResourceLimitExceededError
from app.docx.model import (
    FieldType,
    ParagraphNode,
    StructuralModel,
    TableNode,
)
from app.docx.nodes import Story
from app.docx.properties import LineSpacingMode
from app.docx.reference_layout import Layout, isolated_span, layout_features, measure_layout
from app.docx.thesis import Thesis, describe
from app.docx.units import emu_to, twips_to
from app.docx.warnings import WarningCode, WarningCollector
from app.docx.word_checks import BODY, FLAGS, inspect_word, regions
from app.engine.units.registry import Unit, format_exact

LOCATION_SCHEMA_VERSION = 1

#: Which element type a story's paragraphs belong to.
_STORY_ELEMENT_TYPE: dict[Story, str] = {
    Story.MAIN_DOCUMENT: "PARAGRAPH",
    Story.HEADER: "HEADER",
    Story.FOOTER: "FOOTER",
    Story.FOOTNOTE: "FOOTNOTE",
    Story.ENDNOTE: "ENDNOTE",
    Story.TEXTBOX: "TEXTBOX",
}

#: Element types this analyzer emits formatting facts for.
_FORMATTING_ELEMENT_TYPES = (
    "PARAGRAPH",
    "HEADING",
    "HEADER",
    "FOOTER",
    "FOOTNOTE",
    "ENDNOTE",
    "TEXTBOX",
    "CAPTION",
)


@dataclass(slots=True)
class FactBuilder:
    """Accumulates facts under the documented limits and ordering."""

    limits: AnalyzerLimits
    warnings: WarningCollector
    facts: list[dict[str, Any]]

    def __init__(self, limits: AnalyzerLimits, warnings: WarningCollector) -> None:
        self.limits = limits
        self.warnings = warnings
        self.facts = []

    def add(
        self,
        scope: dict[str, Any],
        value: dict[str, Any],
        *,
        unit: Unit | None = None,
        location: dict[str, Any] | None = None,
    ) -> None:
        property_name = scope.get("property") or scope.get("field")
        if isinstance(property_name, str) and not is_documented(property_name):
            # A property invented somewhere in the parser must never reach a
            # standard. Failing here turns that into a test failure (§41).
            raise ValueError(f"undocumented fact property: {property_name}")

        if len(self.facts) >= self.limits.max_facts:
            raise ResourceLimitExceededError("max_facts", self.limits.max_facts)

        fact: dict[str, Any] = {"scope": scope, "value": value}
        if unit is not None:
            fact["unit"] = str(unit)
        if location is not None:
            fact["location"] = location
        # Exact OOXML extraction carries no confidence: a value read from an
        # attribute is not "1.0 confident", it is simply what the file says (§84).
        fact["provenance"] = {"sourceKind": "OOXML"}
        self.facts.append(fact)


def _number(value: Fraction | int) -> dict[str, Any]:
    return {
        "type": "NUMBER",
        "number": format_exact(value if isinstance(value, Fraction) else Fraction(value)),
    }


def _boolean(value: bool) -> dict[str, Any]:
    return {"type": "BOOLEAN", "boolean": value}


def _string(value: str) -> dict[str, Any]:
    return {"type": "STRING", "text": value[:10000]}


def _enum(value: str) -> dict[str, Any]:
    return {"type": "ENUM", "enumValue": value[:200]}


def _document_scope(name: str) -> dict[str, Any]:
    return {"kind": "DOCUMENT", "property": name}


def _metadata_scope(field: str) -> dict[str, Any]:
    return {"kind": "METADATA", "field": field}


def _element_scope(element_type: str, name: str, level: int | None = None) -> dict[str, Any]:
    scope: dict[str, Any] = {"kind": "ELEMENT", "elementType": element_type, "property": name}
    if level is not None:
        scope["level"] = level
    return scope


def _location(
    node_id: str,
    path: tuple[str, ...],
    *,
    element_type: str | None = None,
    ordinal: int | None = None,
) -> dict[str, Any]:
    """A Location with **no page number**.

    Only reference-rendering facts add a page later. WordprocessingML does not
    store where a paragraph lands once it is laid out, and a counted guess
    would be a fabricated fact wearing the clothes of a measured one (§2, §108).
    """
    location: dict[str, Any] = {
        "locationSchemaVersion": LOCATION_SCHEMA_VERSION,
        "nodeId": node_id,
        "path": list(path[:32]),
    }
    if element_type is not None:
        location["elementType"] = element_type
    if ordinal is not None:
        location["ordinal"] = ordinal
    return location


def _paragraph_element_type(paragraph: ParagraphNode, caption_ids: frozenset[str]) -> str:
    if paragraph.locator.node_id in caption_ids:
        return "CAPTION"
    if paragraph.story is Story.MAIN_DOCUMENT and paragraph.heading_level is not None:
        return "HEADING"
    return _STORY_ELEMENT_TYPE.get(paragraph.story, "PARAGRAPH")


def _distinct(values: list[tuple[Any, dict[str, Any]]]) -> list[tuple[Any, dict[str, Any]]]:
    """First location per distinct value, in first-seen order."""
    seen: dict[Any, dict[str, Any]] = {}
    for value, location in values:
        if value not in seen:
            seen[value] = location
    return list(seen.items())


def _paragraph_facts(
    builder: FactBuilder, paragraph: ParagraphNode, caption_ids: frozenset[str]
) -> None:
    element_type = _paragraph_element_type(paragraph, caption_ids)
    level = paragraph.heading_level if element_type == "HEADING" else None
    location = _location(
        paragraph.locator.node_id, paragraph.locator.path, element_type=element_type
    )

    effective = paragraph.effective

    # --- paragraph-level properties ---------------------------------------
    if effective.alignment is not None:
        builder.add(
            _element_scope(element_type, "paragraphAlignment", level),
            _enum(effective.alignment.value.upper()),
            location=location,
        )
    if effective.line_spacing is not None and effective.line_spacing_mode is not None:
        mode = effective.line_spacing_mode.value
        builder.add(
            _element_scope(element_type, "lineSpacingMode", level),
            _enum(str(mode)),
            location=location,
        )
        builder.add(
            _element_scope(element_type, "lineSpacing", level),
            _number(effective.line_spacing.value),
            unit=Unit.LINES if mode is LineSpacingMode.AUTO else Unit.POINT,
            location=location,
        )
    for name, resolved in (
        ("spacingBefore", effective.spacing_before_points),
        ("spacingAfter", effective.spacing_after_points),
        ("firstLineIndent", effective.first_line_indent_points),
        ("hangingIndent", effective.hanging_indent_points),
        ("indentStart", effective.indent_start_points),
        ("indentEnd", effective.indent_end_points),
    ):
        if resolved is not None:
            builder.add(
                _element_scope(element_type, name, level),
                _number(resolved.value),
                unit=Unit.POINT,
                location=location,
            )
    for name, key in (("keepNext", "keepNext"), ("pageBreakBefore", "pageBreakBefore")):
        resolved_flag = effective.on_off.get(key)
        if resolved_flag is not None:
            builder.add(
                _element_scope(element_type, name, level),
                _boolean(resolved_flag.value),
                location=location,
            )
    bidi = effective.on_off.get("bidi")
    if bidi is not None:
        builder.add(
            _element_scope(element_type, "textDirection", level),
            _enum("RTL" if bidi.value else "LTR"),
            location=location,
        )
    if paragraph.style_id:
        builder.add(
            _element_scope(element_type, "styleId", level),
            _string(paragraph.style_id),
            location=location,
        )

    # --- run properties, one fact per distinct value ----------------------
    fonts: dict[str, list[tuple[Any, dict[str, Any]]]] = {
        "fontFamily": [],
        "fontFamilyComplexScript": [],
        "fontFamilyEastAsian": [],
    }
    sizes: dict[str, list[tuple[Any, dict[str, Any]]]] = {
        "fontSize": [],
        "fontSizeComplexScript": [],
    }
    flags: dict[str, list[tuple[Any, dict[str, Any]]]] = {}
    strings: dict[str, list[tuple[Any, dict[str, Any]]]] = {}

    for run in paragraph.runs:
        if not run.visible or not run.text.strip():
            continue
        run_location = _location(run.locator.node_id, run.locator.path, element_type=element_type)
        for piece in run.segments:
            if piece.font_family is not None:
                key = {
                    "cs": "fontFamilyComplexScript",
                    "eastAsia": "fontFamilyEastAsian",
                }.get(piece.slot, "fontFamily")
                fonts[key].append((piece.font_family, run_location))
            if piece.font_size_points is not None:
                key = "fontSizeComplexScript" if piece.slot == "cs" else "fontSize"
                sizes[key].append((piece.font_size_points, run_location))

        for name, toggle_key in (
            ("bold", "b"),
            ("boldComplexScript", "bCs"),
            ("italic", "i"),
            ("italicComplexScript", "iCs"),
        ):
            resolved_toggle = run.effective.toggle(toggle_key)
            if resolved_toggle is not None:
                flags.setdefault(name, []).append((resolved_toggle.value, run_location))

        for name, resolved_text in (
            ("underline", run.effective.underline),
            ("textColor", run.effective.color),
            ("highlight", run.effective.highlight),
            ("language", run.effective.language),
            ("languageComplexScript", run.effective.complex_language),
        ):
            if resolved_text is not None:
                strings.setdefault(name, []).append((resolved_text.value, run_location))

    for name, entries in fonts.items():
        for value, run_location in _distinct(entries):
            builder.add(
                _element_scope(element_type, name, level), _string(value), location=run_location
            )
    for name, entries in sizes.items():
        for value, run_location in _distinct(entries):
            builder.add(
                _element_scope(element_type, name, level),
                _number(value),
                unit=Unit.POINT,
                location=run_location,
            )
    for name, entries in flags.items():
        for value, run_location in _distinct(entries):
            builder.add(
                _element_scope(element_type, name, level),
                _boolean(value),
                location=run_location,
            )
    for name, entries in strings.items():
        for value, run_location in _distinct(entries):
            builder.add(
                _element_scope(element_type, name, level), _string(value), location=run_location
            )

    # --- list facts --------------------------------------------------------
    if paragraph.numbering is not None:
        numbering = paragraph.numbering
        builder.add(
            _element_scope("LIST", "listLevel"),
            _number(numbering.level),
            unit=Unit.COUNT,
            location=location,
        )
        if numbering.number_format:
            builder.add(
                _element_scope("LIST", "numberFormat"),
                _enum(numbering.number_format.upper()),
                location=location,
            )
        if numbering.start is not None:
            builder.add(
                _element_scope("LIST", "listStartValue"),
                _number(numbering.start),
                unit=Unit.COUNT,
                location=location,
            )


def _table_facts(builder: FactBuilder, table: TableNode) -> None:
    location = _location(table.locator.node_id, table.locator.path, element_type="TABLE")
    builder.add(
        _element_scope("TABLE", "rowCount"),
        _number(table.row_count),
        unit=Unit.COUNT,
        location=location,
    )
    builder.add(
        _element_scope("TABLE", "columnCount"),
        _number(table.column_count),
        unit=Unit.COUNT,
        location=location,
    )
    if table.alignment:
        builder.add(
            _element_scope("TABLE", "tableAlignment"),
            _enum(table.alignment.upper()),
            location=location,
        )
    # Only an absolute width is a length. "pct" and "auto" are not, and
    # converting them to millimetres would invent a measurement.
    if table.width_twips is not None and (table.width_type or "dxa").lower() == "dxa":
        builder.add(
            _element_scope("TABLE", "tableWidth"),
            _number(twips_to(table.width_twips, Unit.POINT)),
            unit=Unit.POINT,
            location=location,
        )


def build_fact_set(
    model: StructuralModel,
    document_id: str,
    extractor_name: str,
    extractor_version: str,
    fact_schema_version: int,
    limits: AnalyzerLimits,
    warnings: WarningCollector,
    citation_analysis: dict[str, Any] | None = None,
    word: ReadResult | None = None,
    declared_style: str | None = None,
) -> dict[str, Any]:
    """The complete fact set for one analysis.

    ``citation_analysis`` is the validated evidence section, when one was
    produced. Left out, no citation fact is emitted and the citation domains
    report UNAVAILABLE — which is the truth for a caller that never looked,
    and not the same thing as a document without citations.
    """
    builder = FactBuilder(limits, warnings)
    thesis = describe(model, warnings)
    caption_ids = thesis.captions | _caption_paragraph_ids(model)
    layout = measure_layout(model, warnings)
    areas = regions(model, caption_ids)
    missing_scoped = set()
    for p in model.paragraphs:
        area_key = areas.get(p.locator.node_id)
        if not area_key:
            continue
        for run in p.runs:
            if run.visible and run.text.strip():
                for segment in run.segments:
                    if segment.font_size_points is None:
                        missing_scoped.add(
                            "bodyFontSize" if area_key == "body" else "tableCellFontSize"
                        )
                    if area_key == "body" and segment.font_family is None:
                        missing_scoped.add("bodyFontFamily")
    observed: dict[str, int] = {}
    counts = {"body": 0, "cell": 0}

    for paragraph in model.paragraphs:
        if not paragraph.revision.visible_in_final:
            continue
        offset = len(builder.facts)
        _paragraph_facts(builder, paragraph, caption_ids)
        area = areas.get(paragraph.locator.node_id)
        if area:
            counts[area] += 1
            aliases = BODY if area == "body" else {"fontSize": "tableCellFontSize"}
            seen = set()
            for fact in builder.facts[offset:]:
                prop = aliases.get(fact["scope"]["property"])
                if prop:
                    seen.add(prop)
                    builder.add(
                        _element_scope("PARAGRAPH", prop),
                        fact["value"],
                        unit=Unit(fact["unit"]) if "unit" in fact else None,
                        location=fact["location"],
                    )
            for prop in seen:
                observed[prop] = observed.get(prop, 0) + 1

    for table in model.tables:
        _table_facts(builder, table)

    _figure_facts(builder, model)
    _document_facts(builder, model)
    _metadata_facts(builder, model)
    project_citation_facts(builder, citation_analysis)

    coverage = build_coverage(model, warnings, citation_analysis)
    _project_thesis(builder, thesis, coverage, model, layout, caption_ids)
    # A closed one-to-one set of unambiguous captions can supply complete
    # coverage for size and alignment even though generic caption discovery is partial.
    if (
        not thesis.partial
        and thesis.objects
        and len(thesis.objects) == len(caption_ids)
        and all(obj.position for obj in thesis.objects)
    ):
        labels = [p for p in model.paragraphs if p.locator.node_id in caption_ids]
        if all(p.effective.alignment is not None for p in labels):
            coverage.append(
                {
                    **_element_scope("CAPTION", "paragraphAlignment"),
                    "status": "COMPLETE",
                    "note": "ALL_OBJECTS_LABELLED",
                }
            )
        if all(
            any(r.visible and r.text.strip() and r.segments for r in p.runs)
            and all(
                seg.font_size_points is not None and seg.slot != "cs"
                for r in p.runs
                if r.visible and r.text.strip()
                for seg in r.segments
            )
            for p in labels
        ):
            for entry in coverage:
                if entry.get("elementType") == "CAPTION" and entry.get("property") == "fontSize":
                    entry.update(status="COMPLETE", note="ALL_OBJECTS_LABELLED")
    for name in [*BODY.values(), "tableCellFontSize"]:
        count = counts["cell" if name == "tableCellFontSize" else "body"]
        known = observed.get(name, 0)
        complete = (
            known == count
            and name not in missing_scoped
            and not thesis.partial
            and (count > 0 or (name == "tableCellFontSize" and not model.tables))
        )
        coverage.append(
            {
                **_element_scope("PARAGRAPH", name),
                "status": "COMPLETE" if complete else "PARTIAL" if known else "UNAVAILABLE",
                "note": f"SCOPED_WORD observed={known} eligible={count}",
            }
        )
    math_scope = _element_scope("EQUATION", "equationRunSize")
    supported = True
    for eq in model.equations:
        if not eq.explicit_sizes:
            supported = False
            continue
        for size in eq.explicit_sizes:
            builder.add(
                math_scope,
                _number(Fraction(size, 2)),
                unit=Unit.POINT,
                location=_location(eq.locator.node_id, eq.locator.path, element_type="EQUATION"),
            )
    coverage.append(
        {
            **math_scope,
            "status": "COMPLETE" if supported and not thesis.partial else "UNAVAILABLE",
            "note": "EXPLICIT_OMML_SIZES",
        }
    )
    flags = inspect_word(word, layout) if word else {}
    for name in FLAGS:
        answer = flags.get(name)
        if answer is not None and not thesis.partial:
            builder.add(_document_scope(name), _boolean(answer))
        else:
            coverage.append(
                {
                    **_document_scope(name),
                    "status": "UNAVAILABLE",
                    "note": "WORD_EVIDENCE_UNRESOLVED " + layout.reason,
                }
            )
    if declared_style:
        builder.add(_document_scope("declaredBibliographyStyle"), _string(declared_style))
    else:
        coverage.append(
            {
                **_document_scope("declaredBibliographyStyle"),
                "status": "UNAVAILABLE",
                "note": "NO_UNAMBIGUOUS_STYLE_DECLARATION",
            }
        )
    paragraphs = [
        p
        for p in model.paragraphs
        if p.story == Story.MAIN_DOCUMENT and p.revision.visible_in_final
    ]
    order = {p.locator.node_id: i for i, p in enumerate(paragraphs)}
    for section in measure_abstracts(model, warnings):
        scope = {"kind": "SECTION", "sectionKey": section.key}
        location = None
        note = section.reason
        if section.heading and section.end:
            location = _location(section.heading.node_id, section.heading.path)
            location["sectionKey"] = section.key
            note += f" start={section.heading.node_id} endExclusive={section.end.node_id}"
        for prop, known in (
            ("abstractPresent", section.present is not None),
            ("abstractWordCount", section.words is not None),
        ):
            coverage.append(
                {
                    **scope,
                    "property": prop,
                    "status": "COMPLETE" if known else "UNAVAILABLE",
                    "note": note,
                }
            )
        span = None
        relative = False
        reason = layout.reason
        if section.present and section.heading and section.end:
            first = order[section.heading.node_id]
            stop = order[section.end.node_id]
            selected = [p for p in paragraphs[first:stop] if p.visible_text.strip()]
            if (
                len(selected) > 1
                and not layout.pages
                and layout.reason
                in {
                    "LAYOUT_COMPLEX_OBJECT",
                    "LAYOUT_FONT_UNAVAILABLE",
                    "LAYOUT_FONT_UNRESOLVED",
                    "LAYOUT_GLYPH_MISSING",
                    "LAYOUT_TABLE_UNSUPPORTED",
                    "LAYOUT_BREAK_UNSUPPORTED",
                    "LAYOUT_BREAK_AMBIGUOUS",
                    "LAYOUT_SPACING_UNSUPPORTED",
                    "LAYOUT_INDENT_UNSUPPORTED",
                    "LAYOUT_EMPTY_PARAGRAPH",
                    "LAYOUT_NUMBERING_UNSUPPORTED",
                }
            ):
                region = isolated_span(
                    model,
                    warnings,
                    paragraphs[first:stop],
                    paragraphs[stop],
                    paragraphs[first - 1] if first else None,
                )
                if region.pages:
                    relative = True
                    span = (1, region.spans[selected[-1].locator.node_id][1])
                elif region.reason != "LAYOUT_NO_INDEPENDENT_BOUNDARY":
                    reason = region.reason
            elif len(selected) > 1 and layout.pages:
                span = (
                    layout.spans[section.heading.node_id][0],
                    layout.spans[selected[-1].locator.node_id][1],
                )
        coverage.append(
            {
                **scope,
                "property": "abstractPageCount",
                "status": "COMPLETE" if span else "UNAVAILABLE",
                "note": f"REFERENCE_V1 relative={relative} first={span[0]} last={span[1]}"
                if span
                else reason
                if section.present
                else section.reason,
            }
        )
        if span:
            builder.add(
                {**scope, "property": "abstractPageCount"},
                _number(span[1] - span[0] + 1),
                unit=Unit.PAGES,
                location=location if relative else {**(location or {}), "page": span[0]},
            )
        if section.present is not None:
            builder.add(
                {**scope, "property": "abstractPresent"},
                _boolean(section.present),
                location=location,
            )
        if section.words is not None:
            builder.add(
                {**scope, "property": "abstractWordCount"},
                _number(section.words),
                unit=Unit.WORDS,
                location=location,
            )

    facts = sorted(builder.facts, key=_fact_sort_key)

    return {
        "factSchemaVersion": fact_schema_version,
        "documentId": document_id,
        "extractor": {"name": extractor_name, "version": extractor_version},
        "coverage": coverage,
        "facts": facts,
    }


def _project_thesis(
    builder: FactBuilder,
    thesis: Thesis,
    coverage: list[dict[str, Any]],
    model: StructuralModel,
    layout: Layout,
    captions: frozenset[str],
) -> None:
    for prop, flag in thesis.flags.items():
        if flag is not None:
            builder.add(_document_scope(prop), _boolean(flag))
        else:
            coverage.append(
                {**_document_scope(prop), "status": "UNAVAILABLE", "note": "INDEX_KIND_UNRESOLVED"}
            )
    for prop, count in thesis.counts.items():
        if count is not None:
            builder.add(_document_scope(prop), _number(count), unit=Unit.COUNT)
        else:
            coverage.append(
                {
                    **_document_scope(prop),
                    "status": "UNAVAILABLE",
                    "note": "THESIS_STRUCTURE_INCOMPLETE",
                }
            )
    # Unresolved adjacency prevents a blanket claim that the other
    # caption domain has been exhausted as well. Absence is conclusive only
    # on a fully classified inventory.
    closed_inventory = all(obj.position is not None for obj in thesis.objects)
    for kind in ("TABLE", "FIGURE"):
        objects = [obj for obj in thesis.objects if obj.kind == kind]
        for prop in ("captionPosition", "captionChapterMatches", "captionSequenceMatches"):
            scope = _element_scope(kind, prop)
            known = bool(objects) or closed_inventory
            for obj in objects:
                value: str | bool | None = (
                    obj.position
                    if prop == "captionPosition"
                    else obj.sequence_matches
                    if prop == "captionSequenceMatches"
                    else obj.number_matches
                )
                if value is None:
                    known = False
                    continue
                loc = _location(obj.locator.node_id, obj.locator.path, element_type=kind)
                builder.add(
                    scope, _enum(value) if isinstance(value, str) else _boolean(value), location=loc
                )
            coverage.append(
                {
                    **scope,
                    "status": "COMPLETE" if known and not thesis.partial else "UNAVAILABLE",
                    "note": "ADJACENT_CAPTION"
                    if objects and known and not thesis.partial
                    else "NO_OBJECTS"
                    if not objects and closed_inventory and not thesis.partial
                    else "CAPTION_UNRESOLVED",
                }
            )
    state = "COMPLETE" if layout.pages else "UNAVAILABLE"
    note = layout.reason
    if layout.reason in {"LAYOUT_COMPLEX_OBJECT", "LAYOUT_TABLE_UNSUPPORTED"}:
        note += "".join(
            f" {name}={value}" for name, value in layout_features(model).items() if value
        )
    coverage.append({**_document_scope("referencePageCount"), "status": state, "note": note})
    for kind in ("PARAGRAPH", "HEADING", "CAPTION"):
        for prop in ("referenceStartPage", "referenceEndPage", "referenceTop"):
            coverage.append({**_element_scope(kind, prop), "status": state, "note": layout.reason})
    if layout.pages is None:
        return
    builder.add(_document_scope("referencePageCount"), _number(layout.pages), unit=Unit.PAGES)
    for p in model.paragraphs:
        span = layout.spans.get(p.locator.node_id)
        if not span:
            continue
        kind = _paragraph_element_type(p, captions)
        loc = _location(p.locator.node_id, p.locator.path, element_type=kind)
        builder.add(
            _element_scope(kind, "referenceTop", p.heading_level if kind == "HEADING" else None),
            _number(Fraction(layout.top_millipoints[p.locator.node_id], 1000)),
            unit=Unit.POINT,
            location={**loc, "page": span[0]},
        )
        for name, page in zip(("referenceStartPage", "referenceEndPage"), span, strict=True):
            builder.add(
                _element_scope(kind, name, p.heading_level if kind == "HEADING" else None),
                _number(page),
                unit=Unit.PAGES,
                location={**loc, "page": page},
            )


def _fact_sort_key(fact: dict[str, Any]) -> tuple[str, ...]:
    """Canonical fact ordering (§86).

    Sorted by scope then location then value, so the artifact's bytes never
    depend on dictionary iteration order or on the order the walker happened
    to discover content in.
    """
    scope = fact["scope"]
    location = fact.get("location") or {}
    value = fact["value"]
    return (
        str(scope.get("kind", "")),
        str(scope.get("elementType", "")),
        str(scope.get("level", "")),
        str(scope.get("property") or scope.get("field") or ""),
        str(location.get("nodeId", "")),
        str(value.get("type", "")),
        str(
            value.get("text")
            or value.get("number")
            or value.get("enumValue")
            or value.get("boolean")
            or ""
        ),
    )


def _caption_paragraph_ids(model: StructuralModel) -> frozenset[str]:
    """Paragraphs a ``SEQ Figure``/``SEQ Table`` field marks as captions (§64).

    Conservative on purpose. A caption is recognized only from a sequence
    field, never from "text that looks like it sits under an image", and the
    caption domain is reported PARTIAL because a document using a localized
    sequence name or a caption style alone will not be recognized.
    """
    from app.docx.fields import caption_kind

    caption_nodes: set[str] = set()
    for field_node in model.fields:
        if field_node.field_type is not FieldType.SEQ:
            continue
        if caption_kind(field_node.sequence_name) is None:
            continue
        # The field's locator sits inside the paragraph; the paragraph is its
        # prefix up to and including the "p:N" segment.
        path = field_node.locator.path
        for index in range(len(path) - 1, -1, -1):
            if path[index].startswith("p:"):
                caption_nodes.add("/".join(path[: index + 1]))
                break
    return frozenset(caption_nodes)


def _figure_facts(builder: FactBuilder, model: StructuralModel) -> None:
    for drawing in model.drawings:
        location = _location(drawing.locator.node_id, drawing.locator.path, element_type="FIGURE")
        builder.add(
            _element_scope("FIGURE", "hasAlternativeText"),
            _boolean(drawing.has_alternative_text),
            location=location,
        )
        builder.add(
            _element_scope("FIGURE", "figurePlacement"),
            _enum(drawing.placement.upper()),
            location=location,
        )
        if drawing.width_emu is not None:
            builder.add(
                _element_scope("FIGURE", "figureWidth"),
                _number(emu_to(drawing.width_emu, Unit.MILLIMETRE)),
                unit=Unit.MILLIMETRE,
                location=location,
            )
        if drawing.height_emu is not None:
            builder.add(
                _element_scope("FIGURE", "figureHeight"),
                _number(emu_to(drawing.height_emu, Unit.MILLIMETRE)),
                unit=Unit.MILLIMETRE,
                location=location,
            )


def _document_facts(builder: FactBuilder, model: StructuralModel) -> None:
    from app.docx.document import user_notes

    # --- per section, never averaged (§29) --------------------------------
    for section in model.sections:
        setup = section.page_setup
        location = _location(
            f"main/section:{section.index + 1}",
            ("main", f"section:{section.index + 1}"),
            ordinal=section.index + 1,
        )
        for name, twips in (
            ("pageWidth", setup.width_twips),
            ("pageHeight", setup.height_twips),
            ("marginTop", setup.margin_top_twips),
            ("marginBottom", setup.margin_bottom_twips),
            ("marginLeft", setup.margin_left_twips),
            ("marginRight", setup.margin_right_twips),
            ("headerDistance", setup.header_distance_twips),
            ("footerDistance", setup.footer_distance_twips),
            ("gutter", setup.gutter_twips),
        ):
            if twips is None:
                continue
            builder.add(
                _document_scope(name),
                _number(twips_to(twips, Unit.MILLIMETRE)),
                unit=Unit.MILLIMETRE,
                location=location,
            )
        if setup.orientation:
            builder.add(
                _document_scope("pageOrientation"),
                _enum(setup.orientation.upper()),
                location=location,
            )
        if setup.section_break_type:
            builder.add(
                _document_scope("sectionBreakType"),
                _enum(setup.section_break_type.upper()),
                location=location,
            )
        if setup.column_count is not None:
            builder.add(
                _document_scope("sectionColumnCount"),
                _number(setup.column_count),
                unit=Unit.COUNT,
                location=location,
            )
        builder.add(
            _document_scope("headerPresent"),
            _boolean(bool(section.headers)),
            location=location,
        )
        builder.add(
            _document_scope("footerPresent"),
            _boolean(bool(section.footers)),
            location=location,
        )

    # --- counts ------------------------------------------------------------
    body_paragraphs = [
        paragraph
        for paragraph in model.paragraphs
        if paragraph.story is Story.MAIN_DOCUMENT and paragraph.revision.visible_in_final
    ]
    footnotes = user_notes(model.notes, Story.FOOTNOTE)
    endnotes = user_notes(model.notes, Story.ENDNOTE)

    for name, count in (
        ("sectionCount", len(model.sections)),
        ("paragraphCount", len(body_paragraphs)),
        (
            "tableCount",
            len([table for table in model.tables if table.story is Story.MAIN_DOCUMENT]),
        ),
        ("figureCount", len(model.drawings)),
        ("equationCount", len(model.equations)),
        ("footnoteCount", len(footnotes)),
        ("endnoteCount", len(endnotes)),
        ("commentCount", model.comment_count),
        ("trackedInsertionCount", model.revisions.insertions),
        ("trackedDeletionCount", model.revisions.deletions),
    ):
        builder.add(_document_scope(name), _number(count), unit=Unit.COUNT)

    counts = model.word_count
    for name, words in (
        ("wordCount", counts.body_words),
        ("bodyWordCount", counts.body_words),
        ("footnoteWordCount", counts.footnote_words),
        ("endnoteWordCount", counts.endnote_words),
        ("totalVisibleWordCount", counts.total_visible_words),
    ):
        builder.add(_document_scope(name), _number(words), unit=Unit.WORDS)
    builder.add(
        _document_scope("characterCount"),
        _number(counts.body_characters),
        unit=Unit.CHARACTERS,
    )
    builder.add(
        _document_scope("characterCountNoWhitespace"),
        _number(counts.body_characters_no_spaces),
        unit=Unit.CHARACTERS,
    )

    # --- presence flags ----------------------------------------------------
    hidden_present = any(run.hidden for paragraph in model.paragraphs for run in paragraph.runs)
    if model.mirror_margins:
        builder.warnings.add(WarningCode.MIRRORED_MARGINS_PAGE_SIDE_UNKNOWN)

    for name, flag in (
        ("trackedChangesPresent", model.revisions.present),
        ("trackedFormattingChangesPresent", model.revisions.formatting_changes > 0),
        ("commentsPresent", model.comment_count > 0),
        ("hiddenTextPresent", hidden_present),
        ("mirrorMargins", model.mirror_margins),
    ):
        builder.add(_document_scope(name), _boolean(flag))


def _metadata_facts(builder: FactBuilder, model: StructuralModel) -> None:
    metadata = model.metadata
    for field_name, value in (
        ("title", metadata.title),
        ("subject", metadata.subject),
        ("creator", metadata.creator),
        ("keywords", metadata.keywords),
        ("description", metadata.description),
        ("language", metadata.language),
        ("created", metadata.created),
        ("modified", metadata.modified),
    ):
        if value:
            builder.add(_metadata_scope(field_name), _string(value))


def _missing_font_domains(model: StructuralModel) -> set[tuple[str, str]]:
    """Missing *used* properties, scoped like the facts they could have emitted.

    A theme warning in an unused channel or an overridden style is diagnostic,
    not evidence that visible body text is unreadable. Conversely, a run with
    no declared font/size must not disappear into a confident PASS or N/A.
    """
    missing: set[tuple[str, str]] = set()
    caption_ids = _caption_paragraph_ids(model)
    for paragraph in model.paragraphs:
        if not paragraph.revision.visible_in_final:
            continue
        element_type = _paragraph_element_type(paragraph, caption_ids)
        for run in paragraph.runs:
            if not run.visible or not run.text.strip():
                continue
            for piece in run.segments:
                family = {
                    "cs": "fontFamilyComplexScript",
                    "eastAsia": "fontFamilyEastAsian",
                }.get(piece.slot, "fontFamily")
                size = "fontSizeComplexScript" if piece.slot == "cs" else "fontSize"
                if piece.font_family is None:
                    missing.add((element_type, family))
                if piece.font_size_points is None:
                    missing.add((element_type, size))
    return missing


def build_coverage(
    model: StructuralModel,
    warnings: WarningCollector,
    citation_analysis: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """Declare what the analyzer could and could not see (§83).

    Written out deliberately rather than defaulted, because the default in the
    rule engine is UNAVAILABLE and a domain that really was read completely
    has to say so for a rule to produce a verdict at all.
    """
    entries: list[dict[str, Any]] = []

    # Rendered layout is not in the file. Not "we did not look" — not there.
    entries.append(
        {
            "kind": "PAGE",
            "status": "UNAVAILABLE",
            "note": "WordprocessingML does not store rendered pagination",
        }
    )

    missing_fonts = _missing_font_domains(model)
    style_partial = (
        warnings.has(WarningCode.STYLE_CYCLE)
        or warnings.has(WarningCode.STYLE_PARENT_MISSING)
        or warnings.has(WarningCode.STYLE_CHAIN_TOO_DEEP)
    )
    markup_partial = warnings.has(WarningCode.UNSUPPORTED_MARKUP)
    # An unread AlternateContent branch could have declared a different shape
    # or text box; it cannot have declared different paragraph formatting.
    alternate_branch = warnings.has(WarningCode.ALTERNATE_CONTENT_BRANCH_SELECTED) or warnings.has(
        WarningCode.ALTERNATE_CONTENT_FALLBACK_USED
    )
    numbering_partial = warnings.has(WarningCode.NUMBERING_REFERENCE_MISSING)
    table_partial = warnings.has(WarningCode.TABLE_STYLE_CONDITIONAL_IGNORED)

    formatting_status = "PARTIAL" if (style_partial or markup_partial) else "COMPLETE"

    for element_type in _FORMATTING_ELEMENT_TYPES:
        base = "PARTIAL" if element_type == "CAPTION" else formatting_status
        if element_type == "TEXTBOX" and warnings.has(
            WarningCode.ALTERNATE_TEXTBOX_CONTENT_UNRESOLVED
        ):
            base = "PARTIAL"
        entries.append(
            {
                "kind": "ELEMENT",
                "elementType": element_type,
                "status": base,
                **(
                    {"note": "captions are recognized from SEQ fields only"}
                    if element_type == "CAPTION"
                    else {}
                ),
            }
        )
        for property_name in (
            "fontFamily",
            "fontFamilyComplexScript",
            "fontFamilyEastAsian",
            "fontSize",
            "fontSizeComplexScript",
        ):
            entries.append(
                {
                    "kind": "ELEMENT",
                    "elementType": element_type,
                    "property": property_name,
                    "status": (
                        "PARTIAL"
                        if base == "PARTIAL" or (element_type, property_name) in missing_fonts
                        else "COMPLETE"
                    ),
                }
            )

    entries.append(
        {
            "kind": "ELEMENT",
            "elementType": "TABLE",
            "status": "PARTIAL" if table_partial else "COMPLETE",
            **(
                {"note": "conditional table-style formatting is not resolved"}
                if table_partial
                else {}
            ),
        }
    )
    entries.append(
        {
            "kind": "ELEMENT",
            "elementType": "LIST",
            "status": "PARTIAL" if numbering_partial else "COMPLETE",
        }
    )
    entries.append(
        {
            "kind": "ELEMENT",
            "elementType": "FIGURE",
            "status": "PARTIAL" if (markup_partial or alternate_branch) else "COMPLETE",
            "note": "legacy VML pictures carry no extent",
        }
    )
    entries.append({"kind": "ELEMENT", "elementType": "EQUATION", "status": "COMPLETE"})
    entries.append(
        {
            "kind": "ELEMENT",
            "elementType": "FIGURE",
            "property": "figurePlacement",
            "status": (
                "PARTIAL"
                if markup_partial
                or warnings.has(WarningCode.ALTERNATE_DRAWING_PLACEMENT_UNRESOLVED)
                else "COMPLETE"
            ),
        }
    )
    # Citations, from Phase 18. A Word-native CITATION field is structural, so
    # it is now covered; a rendered reference entry is still identified by
    # classification and is still UNAVAILABLE. The entries are computed from
    # the citation evidence rather than written out here, because what they
    # may claim depends on what that evidence established.
    entries.extend(citation_coverage_entries(citation_analysis))

    entries.append({"kind": "DOCUMENT", "status": "COMPLETE"})
    entries.append(
        {
            "kind": "DOCUMENT",
            "property": "pageCount",
            "status": "UNAVAILABLE",
            "note": "a saved page count is a stale application hint, not a measurement",
        }
    )
    for property_name in ("marginLeft", "marginRight"):
        entries.append(
            {
                "kind": "DOCUMENT",
                "property": property_name,
                "status": "PARTIAL" if model_has_mirrored_margins(model) else "COMPLETE",
                **(
                    {"note": "mirrored margins depend on page parity"}
                    if model_has_mirrored_margins(model)
                    else {}
                ),
            }
        )

    entries.append(
        {
            "kind": "METADATA",
            "status": "COMPLETE" if _metadata_present(model) else "UNAVAILABLE",
        }
    )
    return entries


def model_has_mirrored_margins(model: StructuralModel) -> bool:
    """Mirrored margins make "left" mean "inside", which needs page parity."""
    return model.mirror_margins


def _metadata_present(model: StructuralModel) -> bool:
    metadata = model.metadata
    return any(
        (
            metadata.title,
            metadata.subject,
            metadata.creator,
            metadata.created,
            metadata.modified,
        )
    )
