"""Walking WordprocessingML into the structural model (§22, §23, §55, §58).

This is where the document is actually read. The walker descends every story,
and it descends *through* containers rather than around them: a paragraph
nested in a content control (``w:sdt``), a hyperlink or a custom-XML wrapper
is still a paragraph, and losing it because of its wrapper would silently
shrink a word count and hide a formatting violation (§23).

Three decisions are applied while walking rather than afterwards:

* **The revision view** (§55). The default view is FINAL, so ``w:del`` and
  ``w:moveFrom`` content is recorded with its state and excluded from visible
  text, while ``w:ins`` and ``w:moveTo`` content is ordinary content that
  happens to be marked.
* **Markup compatibility** (§21). ``mc:AlternateContent`` offers the same
  content twice; taking both would double-count it and taking neither would
  lose it. The first ``mc:Choice`` is preferred, ``mc:Fallback`` is used when
  there is no choice, and geometry stays PARTIAL; formatting needs branch equivalence.
* **Hidden text** (§58). A run whose effective properties hide it is kept in
  the model — the document does contain it — but marked, so no count treats it
  as ordinary body text.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, fields, replace
from xml.etree.ElementTree import Element

from app.docx.anchors import anchor_geometry
from app.docx.citations.evidence import (
    BIBLIOGRAPHY_KEYWORD,
    CITATION_KEYWORD,
    BibliographyFieldMarker,
    NativeCitationField,
    RenderedReferenceParagraph,
)
from app.docx.limits import AnalyzerLimits, ResourceLimitExceededError
from app.docx.model import (
    EQUATION_FORMAT_LEGACY_OLE,
    DrawingNode,
    EquationNode,
    FieldNode,
    FieldType,
    ParagraphNode,
    RevisionState,
    RunNode,
    SegmentNode,
    TableCellNode,
    TableNode,
    TableRowNode,
)
from app.docx.namespaces import NS_MARKUP_COMPATIBILITY, NS_OFFICE_MATH, Namespaces, local_name
from app.docx.nodes import (
    KIND_CELL,
    KIND_DRAWING,
    KIND_EQUATION,
    KIND_FIELD,
    KIND_PARAGRAPH,
    KIND_ROW,
    KIND_RUN,
    KIND_TABLE,
    NodePath,
    Story,
    build_locator,
)
from app.docx.numbering import NumberingCatalogue
from app.docx.properties import (
    PropertyLayer,
    PropertySource,
    resolve_paragraph_properties,
    resolve_run_properties,
)
from app.docx.rawprops import parse_paragraph_properties, parse_run_properties
from app.docx.script import segment as segment_text
from app.docx.settings import DocumentSettings
from app.docx.styles import StyleCatalogue, StyleType, outer_rules
from app.docx.theme import DocumentTheme
from app.docx.units import parse_int
from app.docx.warnings import WarningCode, WarningCollector

#: Wrappers whose children are ordinary content and must be descended into.
_TRANSPARENT_CONTAINERS = frozenset({"sdtContent", "customXml", "smartTag", "bdo", "dir"})


@dataclass(slots=True)
class WalkContext:
    """Everything the walker needs, gathered once."""

    namespaces: Namespaces
    styles: StyleCatalogue
    numbering: NumberingCatalogue
    theme: DocumentTheme
    settings: DocumentSettings
    limits: AnalyzerLimits
    warnings: WarningCollector

    paragraphs: list[ParagraphNode] = field(default_factory=list)
    tables: list[TableNode] = field(default_factory=list)
    fields: list[FieldNode] = field(default_factory=list)
    drawings: list[DrawingNode] = field(default_factory=list)
    equations: list[EquationNode] = field(default_factory=list)
    used_style_ids: set[str] = field(default_factory=set)
    #: Word-native citation evidence (Phase 18). Kept apart from ``fields``
    #: because it carries the citation tag, which is user content and must
    #: reach the artifact only inside the bounded ``citationAnalysis`` section.
    citation_fields: list[NativeCitationField] = field(default_factory=list)
    bibliography_fields: list[BibliographyFieldMarker] = field(default_factory=list)
    reference_paragraphs: list[RenderedReferenceParagraph] = field(default_factory=list)
    #: Optional node id → (part name, element) index, populated only when a
    #: caller asks for one.
    #:
    #: Phase 12 has to edit *exactly* the element a Phase 6 node id names. The
    #: only way to be certain of that is to let the walker that assigns the id
    #: hand back the element it assigned it to; a second walker written to the
    #: same rules would be a second chance to get the rules subtly wrong, and
    #: the cost of being wrong is an edit to the wrong paragraph of somebody's
    #: thesis. Left None during ordinary analysis, so nothing keeps an element
    #: tree alive after the walk.
    elements: dict[str, tuple[str, Element]] | None = None
    insertions: int = 0
    deletions: int = 0
    moves: int = 0
    formatting_changes: int = 0
    cell_condition: PropertyLayer | None = None
    textbox_owners: dict[Element, str] = field(default_factory=dict)
    #: Paragraph node ids produced by the current story, in document order.
    current_story_paragraphs: list[str] = field(default_factory=list)

    def check_limits(self) -> None:
        if len(self.paragraphs) > self.limits.max_paragraphs:
            raise ResourceLimitExceededError("max_paragraphs", self.limits.max_paragraphs)
        if len(self.tables) > self.limits.max_tables:
            raise ResourceLimitExceededError("max_tables", self.limits.max_tables)
        if len(self.drawings) > self.limits.max_drawings:
            raise ResourceLimitExceededError("max_drawings", self.limits.max_drawings)


@dataclass(slots=True)
class StoryWalk:
    """State for one story being walked."""

    story: Story
    key: str
    path: NodePath
    section_index: int | None
    #: The package part this story's elements live in. Carried so an element
    #: index can say which part to rewrite, not only which element to change.
    part_name: str = ""
    #: Section index for the paragraph currently being read; advances when a
    #: paragraph carries a section-terminating ``w:sectPr``.
    current_section: int = 0
    run_count: int = 0
    cell_count: int = 0
    #: Instruction text accumulated inside a complex field (begin…separate).
    field_instruction: str | None = None
    #: Open complex fields, innermost last, classified at the separator.
    #:
    #: A stack rather than a flag or a counter because fields nest. Word puts
    #: a ``HYPERLINK`` inside a bibliography entry routinely, and its ``end``
    #: would close the bibliography if the two were not told apart — which
    #: would silently cut the reference list short at its first linked entry
    #: and leave the rest of the document looking like ordinary prose.
    open_fields: list[str] = field(default_factory=list)
    toc_in_paragraph: bool = False

    @property
    def inside_bibliography(self) -> bool:
        return BIBLIOGRAPHY_KEYWORD in self.open_fields


def _style_layers(
    context: WalkContext,
    paragraph_style_id: str | None,
    character_style_id: str | None,
    table_style_id: str | None,
) -> tuple[PropertyLayer, ...]:
    """The style hierarchy for one run or paragraph, in application order.

    Order is the specification's (§33): document defaults, table style,
    numbering style, paragraph style chain, character style chain. Direct
    formatting is appended by the caller, because only it knows what was
    declared on the element itself.
    """
    layers: list[PropertyLayer] = [
        PropertyLayer(
            source=PropertySource.DOCUMENT_DEFAULT,
            style_id=None,
            run=context.styles.defaults.run,
            paragraph=context.styles.defaults.paragraph,
        )
    ]

    if table_style_id:
        for style in context.styles.chain(
            table_style_id, context.warnings, context.limits, StyleType.TABLE
        ):
            layers.append(
                PropertyLayer(
                    source=PropertySource.TABLE_STYLE,
                    style_id=style.style_id,
                    run=style.run,
                    paragraph=style.paragraph,
                )
            )

    if context.cell_condition is not None and context.cell_condition.style_id == table_style_id:
        layers.append(context.cell_condition)

    effective_paragraph_style = paragraph_style_id or context.styles.default_style_ids.get(
        StyleType.PARAGRAPH
    )
    if effective_paragraph_style:
        for style in context.styles.chain(
            effective_paragraph_style, context.warnings, context.limits, StyleType.PARAGRAPH
        ):
            layers.append(
                PropertyLayer(
                    source=PropertySource.PARAGRAPH_STYLE,
                    style_id=style.style_id,
                    run=style.run,
                    paragraph=style.paragraph,
                )
            )

    if character_style_id:
        for style in context.styles.chain(
            character_style_id, context.warnings, context.limits, StyleType.CHARACTER
        ):
            layers.append(
                PropertyLayer(
                    source=PropertySource.CHARACTER_STYLE,
                    style_id=style.style_id,
                    run=style.run,
                    paragraph=style.paragraph,
                )
            )

    return tuple(layers)


def _equivalent_textboxes(element: Element, namespaces: Namespaces) -> bool:
    """Prove identical text-box XML in every alternative before claiming coverage.

    Compare expanded names, attributes and text, not serialized namespace prefixes.
    Different text, formatting, box counts or unknown branches remain uncertain.
    Drawing geometry is deliberately outside this proof.
    """
    branches = list(element)
    allowed = {f"{{{NS_MARKUP_COMPATIBILITY}}}{name}" for name in ("Choice", "Fallback")}
    if (
        len(branches) < 2
        or branches[-1].tag != namespaces.qn("mc:Fallback")
        or any(branch.tag != namespaces.qn("mc:Choice") for branch in branches[:-1])
        or any(branch.tag not in allowed for branch in branches)
    ):
        return False
    boxes = [list(branch.iter(namespaces.qn("w:txbxContent"))) for branch in branches]
    first = boxes[0]
    for alternatives in boxes[1:]:
        if len(first) != len(alternatives):
            return False
        for left, right in zip(first, alternatives, strict=True):
            left_nodes, right_nodes = list(left.iter()), list(right.iter())
            if len(left_nodes) != len(right_nodes):
                return False
            for a, b in zip(left_nodes, right_nodes, strict=True):
                if (a.tag, a.attrib, a.text, len(a)) != (b.tag, b.attrib, b.text, len(b)):
                    return False
    return True


def _branch_placements(branch: Element, namespaces: Namespaces) -> tuple[str, ...] | None:
    """Compare only placement; never infer dimensions from a fallback drawing."""
    placements: list[str] = []
    vml = "urn:schemas-microsoft-com:vml"
    if any(e.tag == f"{{{vml}}}group" for e in branch.iter()):
        return None
    for element in branch.iter():
        if element.tag == namespaces.qn("w:drawing"):
            modes = [
                local_name(c.tag)
                for c in element
                if c.tag in {namespaces.qn("wp:inline"), namespaces.qn("wp:anchor")}
            ]
            if len(modes) != 1:
                return None
            placements.append(modes[0])
        elif element.tag == namespaces.qn("w:pict"):
            shapes = list(element.iter(f"{{{vml}}}shape"))
            if len(shapes) != 1:
                return None
            style = shapes[0].get("style", "")
            pairs = [part.split(":", 1) for part in style.split(";") if part.strip()]
            if any(len(pair) != 2 for pair in pairs):
                return None
            positions = [v.strip().lower() for k, v in pairs if k.strip().lower() == "position"]
            if len(positions) > 1:
                return None
            position = positions[0] if positions else "static"
            if position not in {"static", "absolute"}:
                return None
            placements.append("anchor" if position == "absolute" else "inline")
    return tuple(placements)


def _alternate_branch(element: Element, context: WalkContext) -> Element | None:
    """Which branch of an ``mc:AlternateContent`` to read (§21).

    Exactly one branch is read: taking both would count the same shape twice,
    taking neither would lose it. The richer ``mc:Choice`` is preferred. Either
    way drawing geometry remains PARTIAL. Text-box formatting and placement
    are complete only when their separate branch-equivalence proofs hold.
    """
    context.warnings.add(WarningCode.ALTERNATE_CONTENT_BRANCH_SELECTED)
    if not _equivalent_textboxes(element, context.namespaces):
        context.warnings.add(WarningCode.ALTERNATE_TEXTBOX_CONTENT_UNRESOLVED)
    placements = [_branch_placements(branch, context.namespaces) for branch in element]
    allowed = {context.namespaces.qn("mc:Choice"), context.namespaces.qn("mc:Fallback")}
    if (
        len(placements) < 2
        or element[-1].tag != context.namespaces.qn("mc:Fallback")
        or any(branch.tag != context.namespaces.qn("mc:Choice") for branch in list(element)[:-1])
        or any(branch.tag not in allowed for branch in element)
        or any(p is None or p != placements[0] for p in placements)
    ):
        context.warnings.add(WarningCode.ALTERNATE_DRAWING_PLACEMENT_UNRESOLVED)
    choice: Element | None = None
    fallback: Element | None = None
    for child in element:
        name = local_name(child.tag)
        if name == "Choice" and choice is None:
            choice = child
        elif name == "Fallback":
            fallback = child
    if choice is not None:
        return choice
    if fallback is not None:
        context.warnings.add(WarningCode.ALTERNATE_CONTENT_FALLBACK_USED)
        return fallback
    context.warnings.add(WarningCode.UNSUPPORTED_MARKUP, element="AlternateContent")
    return None


def _iter_content(element: Element, context: WalkContext) -> list[Element]:
    """Children to treat as content, unwrapping transparent containers.

    Content controls, custom XML and smart tags wrap real content; their
    children are the document. ``mc:AlternateContent`` is resolved to one
    branch here so no caller sees both.
    """
    result: list[Element] = []
    for child in element:
        name = local_name(child.tag)
        if child.tag == f"{{{NS_MARKUP_COMPATIBILITY}}}AlternateContent":
            branch = _alternate_branch(child, context)
            if branch is not None:
                result.extend(_iter_content(branch, context))
            continue
        if name == "sdt":
            content = None
            for grandchild in child:
                if local_name(grandchild.tag) == "sdtContent":
                    content = grandchild
                    break
            if content is not None:
                result.extend(_iter_content(content, context))
            continue
        if name in _TRANSPARENT_CONTAINERS:
            result.extend(_iter_content(child, context))
            continue
        result.append(child)
    return result


_REVISION_BY_TAG: dict[str, RevisionState] = {
    "ins": RevisionState.INSERTED,
    "del": RevisionState.DELETED,
    "moveTo": RevisionState.MOVED_TO,
    "moveFrom": RevisionState.MOVED_FROM,
}


def _run_children(run: Element, context: WalkContext) -> list[Element]:
    """A run's children with ``mc:AlternateContent`` resolved to one branch.

    Word puts AlternateContent *inside* a run for shapes and text boxes, not
    only at block level, so resolving it only in block containers would leave
    the common case unhandled — and silently lose whichever branch nobody
    looked at.
    """
    children: list[Element] = []
    for child in run:
        if child.tag == f"{{{NS_MARKUP_COMPATIBILITY}}}AlternateContent":
            branch = _alternate_branch(child, context)
            if branch is not None:
                children.extend(branch)
            continue
        children.append(child)
    return children


def _run_text(run: Element, context: WalkContext, breaks: list[tuple[int, str]]) -> str:
    """Visible text of one run under the FINAL view.

    ``w:delText`` holds deleted text and is read only so the model knows it
    exists; it never becomes visible text. ``w:tab`` and ``w:br`` contribute a
    separator so that "a<tab>b" is two words rather than one.
    """
    namespaces = context.namespaces
    pieces: list[str] = []
    length = 0
    for child in _run_children(run, context):
        name = local_name(child.tag)
        if name == "t":
            pieces.append(child.text or "")
        elif name == "delText":
            # Present for accounting only; excluded from the FINAL view.
            continue
        elif name in {"tab", "br", "cr"}:
            kind = child.get(namespaces.qn("w:type"), "textWrapping") if name == "br" else name
            breaks.append((length, kind))
            pieces.append(" ")
        elif name == "noBreakHyphen":
            pieces.append("-")
        elif name == "softHyphen":
            continue
        elif name == "sym":
            char = child.get(namespaces.qn("w:char"))
            pieces.append(" " if char else "")
        else:
            continue
        length += len(pieces[-1])
    return "".join(pieces)


def _walk_run(
    run: Element,
    context: WalkContext,
    walk: StoryWalk,
    paragraph_style_id: str | None,
    table_style_id: str | None,
    revision: RevisionState,
) -> RunNode:
    namespaces = context.namespaces
    walk.run_count += 1
    if walk.run_count > context.limits.max_runs:
        raise ResourceLimitExceededError("max_runs", context.limits.max_runs)

    direct = parse_run_properties(run.find(namespaces.qn("w:rPr")), namespaces)
    if direct.style_id:
        context.used_style_ids.add(direct.style_id)
    if direct.has_formatting_revision:
        context.formatting_changes += 1

    layers = _style_layers(context, paragraph_style_id, direct.style_id, table_style_id)
    layers = (
        *layers,
        PropertyLayer(source=PropertySource.DIRECT_FORMATTING, style_id=None, run=direct),
    )
    effective = resolve_run_properties(layers, context.theme, context.warnings)

    walk.path.push(KIND_RUN)
    locator = build_locator(walk.story, walk.path.snapshot())
    if locator.truncated:
        context.warnings.add(WarningCode.NODE_ID_TRUNCATED)
    if context.elements is not None and not locator.truncated:
        context.elements[locator.node_id] = (walk.part_name, run)

    breaks: list[tuple[int, str]] = []
    text = _run_text(run, context, breaks)
    segments: list[SegmentNode] = []
    for piece in segment_text(text):
        font = effective.font_for_slot(piece.slot)
        size = effective.size_for_slot(piece.slot)
        segments.append(
            SegmentNode(
                channel=str(piece.channel),
                slot=str(piece.slot),
                length=piece.length,
                font_family=font.value if font else None,
                font_size_points=size.value if size else None,
            )
        )

    _collect_run_children(run, context, walk)
    walk.path.pop()

    hidden_toggle = effective.toggle("vanish")
    web_hidden = effective.on_off.get("webHidden")
    hidden = bool(hidden_toggle and hidden_toggle.value) or bool(web_hidden and web_hidden.value)

    return RunNode(
        locator=locator,
        text=text,
        revision=revision,
        hidden=hidden,
        effective=effective,
        segments=tuple(segments),
        character_style_id=direct.style_id,
        breaks=tuple(breaks),
    )


def _collect_run_children(run: Element, context: WalkContext, walk: StoryWalk) -> None:
    """Drawings and equations carried inside a run."""
    for child in _run_children(run, context):
        name = local_name(child.tag)
        if name == "drawing":
            _record_drawing(child, context, walk)
        elif name == "object" and _legacy_equation_class(child) is not None:
            # A legacy equation object (MathType, Equation 3.0): an equation,
            # not a figure. Only the XML around it is read — the embedded
            # binary is never opened here, and ingestion admitted it only
            # after classifying it structurally.
            _record_legacy_equation(child, context, walk)
        elif name in {"object", "pict"}:
            # A legacy VML picture. Recorded as a drawing with no extent: the
            # size lives in a style attribute PalCert does not parse, and an
            # invented size would be worse than none.
            _record_legacy_picture(child, context, walk)
        elif child.tag in {
            f"{{{NS_OFFICE_MATH}}}oMath",
            f"{{{NS_OFFICE_MATH}}}oMathPara",
        }:
            _record_equation(child, context, walk)


def _record_drawing(drawing: Element, context: WalkContext, walk: StoryWalk) -> None:
    namespaces = context.namespaces
    placement = "inline"
    extent: Element | None = None
    no_wrap = False
    for child in drawing:
        name = local_name(child.tag)
        if name in {"inline", "anchor"}:
            placement = name
            wraps = [item.tag for item in child if local_name(item.tag).startswith("wrap")]
            no_wrap = (
                child.tag == namespaces.qn("wp:anchor")
                and wraps == [namespaces.qn("wp:wrapNone")]
                and len(drawing) == 1
            )
            for grandchild in child:
                if local_name(grandchild.tag) == "extent":
                    extent = grandchild
                    break
            break

    has_alt = False
    relationship_id: str | None = None
    for element in drawing.iter():
        name = local_name(element.tag)
        if name == "docPr":
            description = element.get("descr")
            title = element.get("title")
            has_alt = bool((description or "").strip() or (title or "").strip())
        elif name == "blip":
            relationship_id = element.get(namespaces.qn("r:embed")) or element.get(
                namespaces.qn("r:link")
            )

    walk.path.push(KIND_DRAWING)
    locator = build_locator(walk.story, walk.path.snapshot())
    walk.path.pop()

    if context.elements is not None and not locator.truncated:
        context.elements[locator.node_id] = (walk.part_name, drawing)

    geometry = anchor_geometry(drawing, namespaces)
    if geometry and geometry.insets is not None:
        for content in drawing.iter(namespaces.qn("w:txbxContent")):
            context.textbox_owners[content] = locator.node_id
    context.drawings.append(
        DrawingNode(
            locator=locator,
            anchor=geometry,
            placement=placement,
            width_emu=parse_int(extent.get("cx")) if extent is not None else None,
            height_emu=parse_int(extent.get("cy")) if extent is not None else None,
            has_alternative_text=has_alt,
            relationship_id=relationship_id,
            no_wrap=no_wrap,
        )
    )
    context.check_limits()


def _record_legacy_picture(element: Element, context: WalkContext, walk: StoryWalk) -> None:
    has_image = any(local_name(child.tag) in {"imagedata", "shape"} for child in element.iter())
    if not has_image:
        return
    walk.path.push(KIND_DRAWING)
    locator = build_locator(walk.story, walk.path.snapshot())
    walk.path.pop()
    context.drawings.append(
        DrawingNode(
            locator=locator,
            placement="inline",
            width_emu=None,
            height_emu=None,
            has_alternative_text=False,
            relationship_id=None,
        )
    )
    context.check_limits()


#: The legacy equation classes ingestion admits (apps/api embedded-objects.ts).
#: Kept in step with that allow-list; an object of any other class is still a
#: picture here, and never reached this engine unless ingestion accepted it.
LEGACY_EQUATION_CLASSES = frozenset({"Equation.DSMT4", "Equation.3"})


def _legacy_equation_class(element: Element) -> str | None:
    for child in element:
        if local_name(child.tag) == "OLEObject":
            prog_id = child.get("ProgID")
            if prog_id in LEGACY_EQUATION_CLASSES and child.get("Type", "Embed") == "Embed":
                return prog_id
    return None


def _preview_points(element: Element, ns: Namespaces) -> tuple[float, float] | None:
    """Use only an inline preview's explicit point dimensions. Never open OLE."""
    shapes = element.findall(ns.qn("v:shape"))
    objects = [c for c in element if local_name(c.tag) == "OLEObject"]
    if len(shapes) != 1 or len(objects) != 1:
        return None
    shape, obj = shapes[0], objects[0]
    if (
        not shape.get("id")
        or shape.get("id") != obj.get("ShapeID")
        or obj.get("DrawAspect") != "Content"
        or shape.find(ns.qn("v:imagedata")) is None
    ):
        return None
    style = shape.get("style", "")
    if len(style) > 128:
        return None
    dimensions = {}
    for part in style.strip().rstrip(";").split(";"):
        match = re.fullmatch(r"(width|height)\s*:\s*([0-9]{1,4}(?:\.[0-9]{1,4})?)pt", part.strip())
        if not match:
            return None
        key, value = match.groups()
        if key in dimensions or not 0 < float(value) <= 2000:
            return None
        dimensions[key] = float(value)
    if len(dimensions) != 2:
        return None
    return dimensions["width"], dimensions["height"]


def _record_legacy_equation(element: Element, context: WalkContext, walk: StoryWalk) -> None:
    legacy_class = _legacy_equation_class(element)
    preview = any(local_name(node.tag) == "imagedata" for node in element.iter())
    walk.path.push(KIND_EQUATION)
    locator = build_locator(walk.story, walk.path.snapshot())
    walk.path.pop()
    context.equations.append(
        EquationNode(
            locator=locator,
            display=False,
            source_format=EQUATION_FORMAT_LEGACY_OLE,
            legacy_class=legacy_class,
            preview_available=preview,
            preview_points=_preview_points(element, context.namespaces),
            semantics_available=False,
        )
    )
    context.warnings.add(WarningCode.LEGACY_EQUATION_SEMANTICS_UNAVAILABLE)
    context.check_limits()


def _record_equation(element: Element, context: WalkContext, walk: StoryWalk) -> None:
    display = element.tag == f"{{{NS_OFFICE_MATH}}}oMathPara"
    walk.path.push(KIND_EQUATION)
    locator = build_locator(walk.story, walk.path.snapshot())
    walk.path.pop()
    q = context.namespaces.qn
    sizes = set()
    complete = True
    for run in element.iter(f"{{{NS_OFFICE_MATH}}}r"):
        if not any(t.text and t.text.strip() for t in run.findall(f"{{{NS_OFFICE_MATH}}}t")):
            continue
        sz = run.find(q("w:rPr") + "/" + q("w:sz"))
        val = parse_int(sz.get(q("w:val"))) if sz is not None else None
        if val is None or not 1 <= val <= 3276:
            complete = False
            break
        sizes.add(val)
    context.equations.append(
        EquationNode(
            locator=locator,
            display=display,
            explicit_sizes=tuple(sorted(sizes)) if complete and sizes else None,
        )
    )


def _record_field(
    instruction: str,
    context: WalkContext,
    walk: StoryWalk,
    revision: RevisionState = RevisionState.UNCHANGED,
) -> str:
    from app.docx.fields import citation_tag, index_kind, parse_instruction

    field_type, keyword, sequence_name = parse_instruction(instruction)
    walk.path.push(KIND_FIELD)
    locator = build_locator(walk.story, walk.path.snapshot())
    walk.path.pop()
    context.fields.append(
        FieldNode(
            locator=locator,
            field_type=field_type,
            instruction_keyword=keyword,
            sequence_name=sequence_name,
            index_kind=index_kind(instruction) if field_type == FieldType.TOC else None,
            final=revision.visible_in_final,
            nested_in_index="TOC" in walk.open_fields,
        )
    )
    if field_type == FieldType.TOC:
        walk.toc_in_paragraph = True
    if keyword == CITATION_KEYWORD:
        context.citation_fields.append(
            NativeCitationField(
                locator=locator,
                tag=citation_tag(instruction),
                revision=revision,
            )
        )
    elif keyword == BIBLIOGRAPHY_KEYWORD:
        context.bibliography_fields.append(
            BibliographyFieldMarker(locator=locator, revision=revision)
        )
    return keyword


def _heading_level(outline_level: int | None) -> int | None:
    """Outline level 0-8 is heading level 1-9 (§45).

    Level 9 is WordprocessingML's "body text" and is deliberately not a
    heading. Nothing here looks at boldness or font size: a visually large
    paragraph is not structurally a heading, and treating it as one would put
    a guess into a deterministic fact.
    """
    if outline_level is None:
        return None
    if 0 <= outline_level <= 8:
        return outline_level + 1
    return None


def walk_paragraph(
    paragraph: Element,
    context: WalkContext,
    walk: StoryWalk,
    *,
    revision: RevisionState = RevisionState.UNCHANGED,
    table_style_id: str | None = None,
    in_table: bool = False,
) -> ParagraphNode:
    namespaces = context.namespaces
    direct = parse_paragraph_properties(paragraph.find(namespaces.qn("w:pPr")), namespaces)
    if direct.style_id:
        context.used_style_ids.add(direct.style_id)
        if context.styles.present and context.styles.get(direct.style_id) is None:
            context.warnings.add(WarningCode.STYLE_PARENT_MISSING, styleId=direct.style_id)
    if direct.has_formatting_revision:
        context.formatting_changes += 1

    layers = _style_layers(context, direct.style_id, None, table_style_id)
    numbering_layers: list[PropertyLayer] = []
    effective_pre = resolve_paragraph_properties(
        (*layers, PropertyLayer(PropertySource.DIRECT_FORMATTING, None, paragraph=direct))
    )
    resolved_numbering = context.numbering.resolve(
        effective_pre.numbering_id, effective_pre.numbering_level, context.warnings
    )
    if resolved_numbering is not None:
        from app.docx.rawprops import RawParagraphProperties

        numbering_layers.append(
            PropertyLayer(
                source=PropertySource.NUMBERING_STYLE,
                style_id=f"num:{resolved_numbering.numbering_id}",
                paragraph=RawParagraphProperties(indentation=resolved_numbering.indentation),
            )
        )

    # Numbering sits between table and paragraph styles in the hierarchy, so
    # it is spliced in rather than appended (§33).
    ordered = (
        layers[:1]
        + tuple(numbering_layers)
        + layers[1:]
        + (PropertyLayer(PropertySource.DIRECT_FORMATTING, None, paragraph=direct),)
    )
    effective = resolve_paragraph_properties(ordered)

    walk.path.push(KIND_PARAGRAPH)
    locator = build_locator(walk.story, walk.path.snapshot())
    if locator.truncated:
        context.warnings.add(WarningCode.NODE_ID_TRUNCATED)
    if context.elements is not None and not locator.truncated:
        # A truncated id names no single element unambiguously, so it is left
        # out rather than indexed under a name that could collide.
        context.elements[locator.node_id] = (walk.part_name, paragraph)

    runs: list[RunNode] = []
    # A bibliography field's result spans paragraphs: its `separate` is inside
    # the first one and its `end` inside the last, so a paragraph belongs to
    # the region if the field was open when the paragraph started *or* when it
    # finished. Reading the depth only afterwards would drop the last entry.
    opened_before = walk.inside_bibliography
    walk.toc_in_paragraph = "TOC" in walk.open_fields
    _walk_paragraph_content(
        paragraph, context, walk, direct.style_id, table_style_id, revision, runs
    )
    walk.path.pop()

    text = "".join(run.text for run in runs if run.visible)
    if len(text) > context.limits.max_retained_text_chars:
        text = text[: context.limits.max_retained_text_chars]

    # After the retention limit, not before: a reference entry is retained
    # text like any other, and citation evidence is not a way around the
    # minimization bound the rest of the model observes.
    if (opened_before or walk.inside_bibliography) and text.strip():
        context.reference_paragraphs.append(
            RenderedReferenceParagraph(locator=locator, text=text, revision=revision)
        )

    mark_face = None
    mark_size = None
    if not text:
        mark = direct.mark_run
        bidi = effective.on_off.get("bidi")
        if not mark.style_id:
            sources = (mark, *(layer.run for layer in reversed(layers)))
            # Empty marks have their own character direction, independent of
            # the paragraph alignment. Keep the original strict size below.
            resolved = resolve_run_properties(
                (*layers, PropertyLayer(PropertySource.DIRECT_FORMATTING, None, run=mark)),
                context.theme,
                WarningCollector(context.limits),
            )
            complex_script = any(
                resolved.on_off[name].value for name in ("rtl", "cs") if name in resolved.on_off
            )
            slot = "cs" if complex_script else "ascii"
            family = resolved.font_for_slot(slot)
            size = resolved.size_for_slot(slot)
            bold = resolved.toggle("bCs" if complex_script else "b")
            italic = resolved.toggle("iCs" if complex_script else "i")
            if family and size and 1 <= size.value <= 96 and len(family.value) <= 128:
                mark_face = (
                    family.value,
                    float(size.value),
                    700 if bold and bold.value else 400,
                    "italic" if italic and italic.value else "normal",
                )
            for source in sources:
                mark_size = (
                    source.complex_size_half_points
                    if bidi and bidi.value
                    else source.size_half_points
                )
                if mark_size is not None:
                    break

    marker = None
    if resolved_numbering is not None:
        marker = resolve_run_properties(
            (
                *layers,
                PropertyLayer(PropertySource.DIRECT_FORMATTING, None, run=direct.mark_run),
                PropertyLayer(
                    PropertySource.DIRECT_FORMATTING, None, run=resolved_numbering.marker_run
                ),
            ),
            context.theme,
            context.warnings,
        )
    stops: dict[int, str] = {}
    if any(kind == "tab" for r in runs if r.visible for _, kind in r.breaks):
        for layer in ordered:
            for pos, align in layer.paragraph.tabs:
                if align == "clear":
                    stops.pop(pos, None)
                else:
                    stops[pos] = align

    node = ParagraphNode(
        locator=locator,
        story=walk.story,
        section_index=walk.current_section if walk.story is Story.MAIN_DOCUMENT else None,
        style_id=direct.style_id,
        effective=effective,
        runs=tuple(runs),
        numbering=resolved_numbering,
        heading_level=_heading_level(
            effective.outline_level.value if effective.outline_level else None
        ),
        revision=revision,
        in_table=in_table,
        has_formatting_revision=direct.has_formatting_revision,
        text=text,
        in_toc=walk.toc_in_paragraph,
        mark_half_points=mark_size,
        mark_face=mark_face,
        hidden_mark=direct.mark_run.toggles.get("vanish", False),
        marker=marker,
        default_tab_twips=context.settings.default_tab_twips,
        tab_stops=tuple(sorted(stops.items())),
    )
    context.paragraphs.append(node)
    context.check_limits()

    if direct.has_section_properties and walk.story is Story.MAIN_DOCUMENT:
        walk.current_section += 1

    return node


def _walk_paragraph_content(
    parent: Element,
    context: WalkContext,
    walk: StoryWalk,
    paragraph_style_id: str | None,
    table_style_id: str | None,
    revision: RevisionState,
    runs: list[RunNode],
) -> None:
    """Descend a paragraph's children, following revisions and wrappers."""
    namespaces = context.namespaces
    for child in _iter_content(parent, context):
        name = local_name(child.tag)
        if name == "pPr":
            continue
        if name == "r":
            runs.append(
                _walk_run(child, context, walk, paragraph_style_id, table_style_id, revision)
            )
            _read_complex_field(child, context, walk, revision)
            continue
        if name in _REVISION_BY_TAG:
            state = _REVISION_BY_TAG[name]
            _count_revision(context, state)
            _walk_paragraph_content(
                child, context, walk, paragraph_style_id, table_style_id, state, runs
            )
            continue
        if name == "hyperlink":
            _walk_paragraph_content(
                child, context, walk, paragraph_style_id, table_style_id, revision, runs
            )
            continue
        if name == "fldSimple":
            instruction = child.get(namespaces.qn("w:instr")) or ""
            _record_field(instruction, context, walk, revision)
            _walk_paragraph_content(
                child, context, walk, paragraph_style_id, table_style_id, revision, runs
            )
            continue
        if child.tag in {f"{{{NS_OFFICE_MATH}}}oMath", f"{{{NS_OFFICE_MATH}}}oMathPara"}:
            _record_equation(child, context, walk)
            continue
        if name in {
            "bookmarkStart",
            "bookmarkEnd",
            "proofErr",
            "commentRangeStart",
            "commentRangeEnd",
            "lastRenderedPageBreak",
        }:
            continue


def _count_revision(context: WalkContext, state: RevisionState) -> None:
    if state is RevisionState.INSERTED:
        context.insertions += 1
    elif state is RevisionState.DELETED:
        context.deletions += 1
    elif state in {RevisionState.MOVED_TO, RevisionState.MOVED_FROM}:
        context.moves += 1


def _read_complex_field(
    run: Element,
    context: WalkContext,
    walk: StoryWalk,
    revision: RevisionState = RevisionState.UNCHANGED,
) -> None:
    """Complex fields: ``begin``, ``instrText``…, ``separate``, ``end``.

    Word splits one instruction across several runs whenever it feels like it,
    so " SEQ Figure " can arrive as " SEQ ", "Fig", "ure ". Recording each
    fragment as its own field would invent three fields and lose the sequence
    name; the fragments are therefore accumulated between the field
    characters and flushed once.

    A ``BIBLIOGRAPHY`` field is also tracked across its result, because the
    paragraphs Word wrote between ``separate`` and ``end`` are the reference
    list itself.
    """
    namespaces = context.namespaces
    for child in run:
        name = local_name(child.tag)
        if name == "fldChar":
            kind = (child.get(namespaces.qn("w:fldCharType")) or "").strip().lower()
            if kind == "begin":
                walk.field_instruction = ""
                walk.open_fields.append("")
            elif kind == "separate" and walk.field_instruction is not None:
                instruction = walk.field_instruction.strip()
                walk.field_instruction = None
                if instruction:
                    keyword = _record_field(instruction, context, walk, revision)
                    if walk.open_fields:
                        walk.open_fields[-1] = keyword
            elif kind == "end":
                if walk.field_instruction is not None:
                    instruction = walk.field_instruction.strip()
                    walk.field_instruction = None
                    if instruction:
                        # No separate character: the field has no cached
                        # result, so there is nothing rendered to read.
                        _record_field(instruction, context, walk, revision)
                if walk.open_fields:
                    walk.open_fields.pop()
        elif name == "instrText" and walk.field_instruction is not None:
            walk.field_instruction += child.text or ""


def _cell_variants(
    context: WalkContext, style_id: str, props: Element | None
) -> dict[str, PropertyLayer] | None:
    ns = context.namespaces
    chain = context.styles.chain(style_id, context.warnings, context.limits, StyleType.TABLE)
    if not any(style.has_conditional_formatting for style in chain):
        return {}
    if not chain or any(style.has_conditional_formatting for style in chain[:-1]):
        return None
    conditions = chain[-1].conditions
    look = props.find(ns.qn("w:tblLook")) if props is not None else None
    if conditions is None or look is None:
        return None
    active = {}
    for key, (run, para) in conditions.items():
        if key.startswith("band"):
            continue
        flag = look.get(ns.qn("w:" + key.replace("Col", "Column")))
        if flag not in ("0", "1", "true", "false", "on", "off"):
            return None
        if flag in ("1", "true", "on"):
            active[key] = PropertyLayer(PropertySource.TABLE_STYLE, style_id, run, para)
    return active


def _cell_variant(
    variants: dict[str, PropertyLayer],
    first_row: bool,
    last_row: bool,
    first_col: bool,
    last_col: bool,
) -> PropertyLayer | None:
    # The first cell of a header can match two regions. Apply their emphasis
    # once as one style layer before paragraph, character and direct formatting.
    result = None
    for key, match in (
        ("firstCol", first_col),
        ("lastCol", last_col),
        ("firstRow", first_row),
        ("lastRow", last_row),
    ):
        if match and (layer := variants.get(key)):
            if result is None:
                result = layer
                continue
            # A single row can match both row conditions. Only explicitly
            # declared attributes override earlier ones, including zero/False.
            spacing = layer.paragraph.spacing
            overrides = {
                attr.name: value
                for attr in fields(spacing)
                if (value := getattr(spacing, attr.name)) is not None
            }
            result = replace(
                layer,
                run=replace(layer.run, toggles={**result.run.toggles, **layer.run.toggles}),
                paragraph=replace(
                    layer.paragraph, spacing=replace(result.paragraph.spacing, **overrides)
                ),
            )
    return result


def walk_table(
    table: Element,
    context: WalkContext,
    walk: StoryWalk,
    *,
    depth: int = 0,
    revision: RevisionState = RevisionState.UNCHANGED,
) -> TableNode:
    """One table, its rows, its cells and everything inside them (§49).

    Nested tables are walked recursively and keep their own locators, so a
    paragraph in a table inside a table has an unambiguous address.

    Apply supported edge formatting only for explicit table look flags.
    Unresolved variants still lower the affected coverage to PARTIAL.
    """
    namespaces = context.namespaces
    properties = table.find(namespaces.qn("w:tblPr"))
    style_id: str | None = None
    alignment: str | None = None
    width_twips: int | None = None
    width_type: str | None = None

    if properties is not None:
        style = properties.find(namespaces.qn("w:tblStyle"))
        if style is not None:
            style_id = style.get(namespaces.qn("w:val"))
        justification = properties.find(namespaces.qn("w:jc"))
        if justification is not None:
            alignment = justification.get(namespaces.qn("w:val"))
        width = properties.find(namespaces.qn("w:tblW"))
        if width is not None:
            width_twips = parse_int(width.get(namespaces.qn("w:w")))
            width_type = width.get(namespaces.qn("w:type"))

    if style_id:
        context.used_style_ids.add(style_id)

    variants = _cell_variants(context, style_id, properties) if style_id else {}
    conditional_unresolved = variants is None
    if conditional_unresolved:
        context.warnings.add(WarningCode.TABLE_STYLE_CONDITIONAL_IGNORED, styleId=style_id or "")

    walk.path.push(KIND_TABLE)
    locator = build_locator(walk.story, walk.path.snapshot())

    rows: list[TableRowNode] = []
    elements = [e for e in _iter_content(table, context) if local_name(e.tag) == "tr"]
    for i, row_element in enumerate(elements):
        rows.append(
            _walk_row(
                row_element,
                context,
                walk,
                i,
                style_id,
                depth,
                revision,
                variants or {},
                i == len(elements) - 1,
            )
        )

    walk.path.pop()

    indent = properties.find(namespaces.qn("w:tblInd")) if properties is not None else None
    indent_twips: int | None = 0
    if indent is not None:
        indent_twips = (
            parse_int(indent.get(namespaces.qn("w:w")))
            if indent.get(namespaces.qn("w:type"), "dxa") == "dxa"
            else None
        )
    # Do not infer style borders through an explicit override or cell conflict.
    style_definition = context.styles.styles.get(style_id) if style_id else None
    rules = outer_rules(properties, namespaces)
    if (
        properties is not None
        and properties.find(namespaces.qn("w:tblBorders")) is None
        and style_definition is not None
        and style_definition.style_type == StyleType.TABLE
    ):
        rules = style_definition.outer_rules
    top, bottom = rules
    if elements:
        path = "./" + "/".join(namespaces.qn("w:" + s) for s in ("tc", "tcPr", "tcBorders")) + "/"
        if elements[0].find(path + namespaces.qn("w:top")) is not None:
            top = None
        if elements[-1].find(path + namespaces.qn("w:bottom")) is not None:
            bottom = None
    node = TableNode(
        outer_rules=(top, bottom),
        indent_twips=indent_twips,
        locator=locator,
        story=walk.story,
        style_id=style_id,
        alignment=alignment,
        width_twips=width_twips,
        width_type=width_type,
        rows=tuple(rows),
        depth=depth,
        conditional_formatting_unresolved=conditional_unresolved,
        rtl=properties is not None
        and any(
            e.get(namespaces.qn("w:val"), "1") in ("1", "true", "on")
            for e in properties.findall(namespaces.qn("w:bidiVisual"))
        ),
        grid=tuple(
            parse_int(c.get(namespaces.qn("w:w"))) or 0
            for c in table.findall(namespaces.qn("w:tblGrid") + "/" + namespaces.qn("w:gridCol"))
        ),
        floating=properties is not None and properties.find(namespaces.qn("w:tblpPr")) is not None,
    )
    context.tables.append(node)
    context.check_limits()
    return node


def _walk_row(
    row: Element,
    context: WalkContext,
    walk: StoryWalk,
    index: int,
    table_style_id: str | None,
    depth: int,
    revision: RevisionState,
    variants: dict[str, PropertyLayer],
    last_row: bool,
) -> TableRowNode:
    namespaces = context.namespaces
    walk.path.push(KIND_ROW)
    locator = build_locator(walk.story, walk.path.snapshot())

    properties = row.find(namespaces.qn("w:trPr"))
    is_header = properties is not None and properties.find(namespaces.qn("w:tblHeader")) is not None

    cells: list[TableCellNode] = []
    elements = [e for e in _iter_content(row, context) if local_name(e.tag) == "tc"]
    previous = context.cell_condition
    try:
        for i, cell_element in enumerate(elements):
            context.cell_condition = _cell_variant(
                variants, index == 0, last_row, i == 0, i == len(elements) - 1
            )
            cells.append(
                _walk_cell(cell_element, context, walk, index, i, table_style_id, depth, revision)
            )
    finally:
        context.cell_condition = previous

    walk.path.pop()
    minimum = None
    if properties is not None:
        height = properties.find(namespaces.qn("w:trHeight"))
        if height is not None and height.get(namespaces.qn("w:hRule")) in (None, "atLeast"):
            minimum = parse_int(height.get(namespaces.qn("w:val")))
    return TableRowNode(
        locator=locator, index=index, cells=tuple(cells), is_header=is_header, minimum_twips=minimum
    )


def _walk_cell(
    cell: Element,
    context: WalkContext,
    walk: StoryWalk,
    row_index: int,
    column_index: int,
    table_style_id: str | None,
    depth: int,
    revision: RevisionState,
) -> TableCellNode:
    namespaces = context.namespaces
    walk.cell_count += 1
    if walk.cell_count > context.limits.max_table_cells:
        raise ResourceLimitExceededError("max_table_cells", context.limits.max_table_cells)

    walk.path.push(KIND_CELL)
    locator = build_locator(walk.story, walk.path.snapshot())

    properties = cell.find(namespaces.qn("w:tcPr"))
    grid_span = 1
    cell_unit = "dxa"
    vertical_merge = False
    no_horizontal_edges = False
    width_twips: int | None = None
    if properties is not None:
        edges = properties.find(namespaces.qn("w:tcBorders"))
        if edges is not None:
            no_horizontal_edges = all(
                edges.find(namespaces.qn("w:" + side) + "[@" + namespaces.qn("w:val") + "='nil']")
                is not None
                for side in ("top", "bottom")
            )
        span = properties.find(namespaces.qn("w:gridSpan"))
        if span is not None:
            grid_span = parse_int(span.get(namespaces.qn("w:val"))) or 0
        vertical_merge = any(
            properties.find(namespaces.qn(name)) is not None for name in ("w:vMerge", "w:hMerge")
        )
        width = properties.find(namespaces.qn("w:tcW"))
        if width is not None:
            cell_unit = width.get(namespaces.qn("w:type"), "dxa")
            width_twips = parse_int(width.get(namespaces.qn("w:w")))

    paragraph_ids: list[str] = []
    for child in _iter_content(cell, context):
        name = local_name(child.tag)
        if name == "p":
            node = walk_paragraph(
                child,
                context,
                walk,
                revision=revision,
                table_style_id=table_style_id,
                in_table=True,
            )
            paragraph_ids.append(node.locator.node_id)
        elif name == "tbl":
            walk_table(child, context, walk, depth=depth + 1, revision=revision)

    walk.path.pop()
    return TableCellNode(
        locator=locator,
        row_index=row_index,
        column_index=column_index,
        grid_span=grid_span,
        width_twips=width_twips,
        width_type=cell_unit,
        vertical_merge=vertical_merge,
        no_horizontal_edges=no_horizontal_edges,
        paragraph_ids=tuple(paragraph_ids),
    )


def walk_block_content(
    container: Element,
    context: WalkContext,
    walk: StoryWalk,
) -> tuple[str, ...]:
    """Walk a block-level container: a body, a header, a cell, a note.

    Returns the node ids of the paragraphs produced, in document order, so a
    story can record exactly what it contains.
    """
    paragraph_ids: list[str] = []
    for child in _iter_content(container, context):
        name = local_name(child.tag)
        if name == "p":
            node = walk_paragraph(child, context, walk)
            paragraph_ids.append(node.locator.node_id)
        elif name == "tbl":
            walk_table(child, context, walk)
        elif name in _REVISION_BY_TAG:
            state = _REVISION_BY_TAG[name]
            _count_revision(context, state)
            for nested in _iter_content(child, context):
                if local_name(nested.tag) == "p":
                    node = walk_paragraph(nested, context, walk, revision=state)
                    paragraph_ids.append(node.locator.node_id)
                elif local_name(nested.tag) == "tbl":
                    walk_table(child, context, walk, revision=state)
    return tuple(paragraph_ids)


def find_textbox_contents(root: Element, context: WalkContext) -> list[Element]:
    """Every ``w:txbxContent`` in a tree, in document order (§22).

    Text boxes are a story of their own: their paragraphs are not body
    paragraphs, and a rule about body formatting must not see them. Finding
    them by local name covers both the DrawingML shape form and the legacy
    VML form without needing to know which one this document used.
    """
    found: list[Element] = []
    # A raw iter() also visits the VML shadow of the chosen DrawingML box.
    # Follow the same branch as the run walker and preserve uncertainty
    # warnings for non-equivalent alternatives.
    pending = [root]
    while pending:
        element = pending.pop()
        if element.tag == context.namespaces.qn("mc:AlternateContent"):
            branch = _alternate_branch(element, context)
            if branch is not None:
                pending.append(branch)
            continue
        if element.tag == context.namespaces.qn("w:txbxContent"):
            found.append(element)
        pending.extend(reversed(element))
    return found
