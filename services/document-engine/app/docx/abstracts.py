"""Bounded bilingual abstract sections in the final, visible DOCX story.

A standard chooses the thesis language. The extractor checks that the two
standalone labels are consistent with that profile; it never guesses a
standard from prose. Only counts and structural coordinates leave this module.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass

from app.docx.model import ParagraphNode, StructuralModel
from app.docx.nodes import NodeLocator, Story
from app.docx.warnings import WarningCode, WarningCollector
from app.docx.wordcount import count_words

_TITLES = {
    "abstract": "EN",
    "english abstract": "EN",
    "abstract in english": "EN",
    "الملخص باللغة الإنجليزية": "EN",
    "ملخص الرسالة باللغة الإنجليزية": "EN",
    "الملخص الإنجليزي": "EN",
    "الملخص": "AR",
    "ملخص": "AR",
    "ملخص الدراسة": "AR",
    "ملخص الرسالة": "AR",
    "الملخص العربي": "AR",
    "الملخص باللغة العربية": "AR",
    "ملخص الرسالة باللغة العربية": "AR",
    "arabic abstract": "AR",
    "abstract in arabic": "AR",
}
_END = {
    "epigraph",
    "epigraph page",
    "dedication",
    "acknowledgment",
    "acknowledgments",
    "acknowledgement",
    "acknowledgements",
    "table of contents",
    "introduction",
    "صفحة اقتباس",
    "صفحة اقتباس (الآية القرآنية)",
    "الإهداء",
    "إهداء",
    "الاهداء",
    "الشكر والتقدير",
    "شكر وتقدير",
    "فهرس المحتويات",
    "المقدمة",
}
_DECLARATION = {"declaration", "إقرار", "الإقرار"}
# Editing instructions in the supplied blank templates are not student prose.
_PROMPTS = (
    "(time new romans",
    "(times new roman",
    ")times new roman",
    "(simplified arabic",
    "(simplefied arabic",
    "(لا يزيد عن صفحة واحدة)",
    "(within one page)",
    "this template is in the correct format",
    "this abstract should be written in a paragraph",
    "the first item in your thesis should be an abstract",
    "it is suggested that the abstract be structured as follows",
    "problem: what you tackled, and why",
    "objectives and aims: what you set out to achieve",
    "methodology: how you went about solving the problem",
    "results: what you managed to achieve",
    "conclusions & recommendations: the most important finding (in one or two sentences)",
    "from the abstract, a reader should be able to ascertain",
    "هذا القالب جاهز للكتابة",
    "يقترح أن يتضمن الملخص البنود التالية",
    "أهم نتائج الدراسة: (لا تزيد عن 3 سطور)",
    "أهم توصيات الدراسة: (لا تزيد عن 3 سطور)",
    "ملاحظة: إلزامية اعتماد ترجمة",
    "ملاحظة: الطالب الذي دراسته",
)
# A completed sentence can start with one of these, so match the whole line.
_UNFILLED = {
    'أداة الدراسة: "إن وجدت"',
    'عينة الدراسة: "إن وجدت"',
    "منهج الدراسة: اعتمد الباحث المنهج",
}
_SUBHEADINGS = {
    "هدف الدراسة",
    "أداة الدراسة",
    "عينة الدراسة",
    "منهج الدراسة",
    "أهم نتائج الدراسة",
    "أهم توصيات الدراسة",
    "problem",
    "objectives and aims",
    "methodology",
    "results",
    "conclusions & recommendations",
}


def _label(text: str) -> str:
    """Normalize short labels only. Never normalize the input to count_words."""
    if len(text) > 160:
        return ""
    clean = "".join(
        ch
        for ch in unicodedata.normalize("NFC", text)
        if ch != "\u0640" and unicodedata.category(ch) not in {"Mn", "Cf"}
    )
    return " ".join(clean.casefold().split()).rstrip(": ").strip()


@dataclass(frozen=True, slots=True)
class Abstract:
    key: str
    reason: str
    heading: NodeLocator | None = None
    end: NodeLocator | None = None
    words: int | None = None
    present: bool | None = None


def _measure(
    key: str, language: str, region: list[ParagraphNode], end: ParagraphNode | None
) -> Abstract:
    if end is None:
        return Abstract(key, "ABSTRACT_END_UNKNOWN")
    heading = region[0].locator
    words = 0
    has_script = False
    has_body = False
    for p in region[1:]:
        text = p.visible_text.strip()
        if not text:
            continue
        if p.in_table or p.heading_level is not None:
            return Abstract(key, "ABSTRACT_BOUNDARY_AMBIGUOUS")
        label = _label(text[:160])
        if label.startswith(_PROMPTS) or label in _UNFILLED:
            return Abstract(key, "ABSTRACT_TEMPLATE_INSTRUCTIONS")
        # Standalone subheadings may accompany a completed abstract. They
        # cannot establish its presence or language on their own.
        is_body = label not in _SUBHEADINGS
        if is_body and not has_script:
            script = "ARABIC" if language == "AR" else "LATIN"
            has_script = any(
                ch.isalpha() and unicodedata.name(ch, "").startswith(script) for ch in text
            )
        count = count_words(text)
        has_body = has_body or (is_body and count > 0)
        words += count
    if not words:
        return Abstract(key, "ABSTRACT_EMPTY", heading, end.locator, present=False)
    if not has_body:
        return Abstract(key, "ABSTRACT_TEMPLATE_INSTRUCTIONS")
    if not has_script:
        return Abstract(key, "ABSTRACT_SCRIPT_UNCONFIRMED")
    return Abstract(key, "ABSTRACT_BOUNDED", heading, end.locator, words, True)


def measure_abstracts(model: StructuralModel, warnings: WarningCollector) -> list[Abstract]:
    """Bound each profile by the paired title or a known next section.

    Unknown headings, duplicate titles and incomplete regions do not supply a
    number. Absence requires a closed front matter interval.
    """
    paragraphs: list[ParagraphNode] = []
    titles: list[tuple[int, str]] = []
    stops: list[int] = []
    declarations: list[int] = []
    obscured = False
    for p in model.paragraphs:
        if not p.revision.visible_in_final or p.in_toc:
            continue
        if (p.story == Story.TEXTBOX or p.in_table) and _label(p.visible_text) in _TITLES:
            obscured = True
        if p.story != Story.MAIN_DOCUMENT:
            continue
        style = (p.style_id or "").casefold().replace(" ", "")
        if style.startswith("toc") and style[3:].isdigit():
            continue
        index = len(paragraphs)
        paragraphs.append(p)
        if p.in_table:
            continue
        label = _label(p.visible_text)
        if label in _TITLES:
            titles.append((index, _TITLES[label]))
        elif label in _END:
            stops.append(index)
        elif label in _DECLARATION:
            declarations.append(index)

    incomplete = obscured or any(
        warnings.has(code)
        for code in (
            WarningCode.UNSUPPORTED_MARKUP,
            WarningCode.PART_UNREADABLE,
            WarningCode.NODE_ID_TRUNCATED,
            WarningCode.ALTERNATE_TEXTBOX_CONTENT_UNRESOLVED,
            WarningCode.REVISION_MARKUP_PARTIAL,
            WarningCode.STYLE_CYCLE,
            WarningCode.STYLE_PARENT_MISSING,
            WarningCode.STYLE_CHAIN_TOO_DEEP,
        )
    )
    # A repeated terminal label is not a unique boundary. Distinct later
    # sections (e.g. Dedication followed by Acknowledgments) are normal.
    duplicate_end = bool(stops) and any(
        _label(paragraphs[i].visible_text) == _label(paragraphs[stops[0]].visible_text)
        for i in stops[1:]
    )
    sections: list[Abstract] = []
    for thesis, other in (("AR", "EN"), ("EN", "AR")):
        for language in (thesis, other):
            key = f"THESIS_{thesis}_ABSTRACT_{language}"
            if incomplete:
                sections.append(Abstract(key, "ABSTRACT_INCOMPLETE_SOURCE"))
                continue
            if len(titles) != len({lang for _, lang in titles}):
                sections.append(Abstract(key, "ABSTRACT_DUPLICATE_TITLE"))
                continue
            if len(titles) == 2 and titles[0][1] != thesis:
                sections.append(Abstract(key, "ABSTRACT_ORDER_MISMATCH"))
                continue
            if titles and (
                (stops and stops[0] < titles[-1][0])
                or (declarations and declarations[-1] > titles[0][0])
            ):
                sections.append(Abstract(key, "ABSTRACT_BOUNDARY_AMBIGUOUS"))
                continue
            starts = [i for i, lang in titles if lang == language]
            if not starts:
                if (
                    len(declarations) == 1
                    and stops
                    and declarations[0] < stops[0]
                    and not any(
                        p.heading_level is not None and _label(p.visible_text) not in _TITLES
                        for p in paragraphs[declarations[0] + 1 : stops[0]]
                    )
                ):
                    sections.append(Abstract(key, "ABSTRACT_MISSING", present=False))
                else:
                    sections.append(Abstract(key, "ABSTRACT_START_UNKNOWN"))
                continue
            if len(titles) != 2:
                sections.append(Abstract(key, "ABSTRACT_PAIR_INCOMPLETE"))
                continue
            if language == other and duplicate_end:
                sections.append(Abstract(key, "ABSTRACT_BOUNDARY_AMBIGUOUS"))
                continue
            start = starts[0]
            stop = titles[1][0] if language == thesis else (stops[0] if stops else None)
            sections.append(
                _measure(
                    key,
                    language,
                    paragraphs[start:stop],
                    paragraphs[stop] if stop is not None else None,
                )
            )
    return sections
