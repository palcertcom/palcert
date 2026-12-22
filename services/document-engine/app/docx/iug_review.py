"""Optional IUG guide review. Keep hints local, bounded and outside the fact set."""

from __future__ import annotations

import io
import re
from collections import Counter
from dataclasses import dataclass, field
from typing import Any
from xml.etree.ElementTree import Element

from app.docx.citations.producer import CitationEvidenceInput, build_citation_analysis
from app.docx.citations.sources import discover_source_store
from app.docx.document import ReadResult, user_notes
from app.docx.model import ParagraphNode, StructuralModel
from app.docx.nodes import Story
from app.docx.package import REL_SETTINGS, DocxPackage
from app.docx.warnings import WarningCode, WarningCollector

# Only simple, bounded patterns. A match is a candidate, never an exact link.
_FOLD = str.maketrans(
    "٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹أإآ", "01234567890123456789\u0627\u0627\u0627", "ـًٌٍَُِّْ\u200e\u200f"
)
_YEAR = r"(?:[0-9]{4}م?(?:[a-z]|[،,] ?[\u0621-\u063a\u0641-\u064a])?|n\. ?d\.|د\. ?ت\.?)"
_NAME = r"[a-z\u0621-\u063a\u0641-\u064a][a-z\u0621-\u063a\u0641-\u064a'-]{1,49}"
_ENTRY = re.compile(r"^([^،,()]{2,100})[،,][^()]{0,200}\((" + _YEAR + r")\)")
_PARENS = re.compile(r"\(([^()]{1,300})\)")
_AUTHOR_DATE = re.compile(
    r"("
    + _NAME
    + r")(?: et al\.| واخرون| (?:& |و ?)"
    + _NAME
    + r")?[،,] ?("
    + _YEAR
    + r")(?=$|[،,])"
)
_NARRATIVE = re.compile(
    r"(?<!\w)(" + _NAME + r")(?: et al\.| واخرون| (?:and |و ?)" + _NAME + r")? $"
)
_DATE = re.compile(r"(" + _YEAR + r")(?=$|[،,])")
_LOCATOR = re.compile(r"(?:\bpp?\.|ص(?:ص)?[.:]?|ج\d{1,4}/) *\d|\d{1,6}/\d{1,6}")
_NUMBER = re.compile(r"^(?:\(\d+\)|\d+[-.)]) *")
_HEADINGS = {
    "المصادر والمراجع",
    "قائمة المصادر والمراجع",
    "المراجع",
    "قائمة المراجع",
    "ثبت المصادر والمراجع",
    "the reference list",
    "reference list",
    "references",
    "bibliography",
}
_GROUPS = {
    "المراجع العربية": "ar",
    "المصادر والمراجع العربية": "ar",
    "المراجع الاجنبية": "foreign",
    "المصادر والمراجع الاجنبية": "foreign",
    "arabic references": "ar",
    "foreign references": "foreign",
    "english references": "foreign",
}
_LETTERS = "ابتثجحخدذرزسشصضطظعغفقكلمنهوي"
_ORDER = {c: i for i, c in enumerate(_LETTERS)}
_LIMIT = 5000


def _fold(text: str) -> str:
    return " ".join(text.translate(_FOLD).casefold().split())


def _key(name: str, year: str) -> tuple[str, str]:
    return name, re.sub(r"(?<=\d)م|[،,. ]", "", year)


@dataclass
class _Review:
    counts: Counter[str] = field(default_factory=Counter)
    examples: list[dict[str, Any]] = field(default_factory=list)
    citations: list[tuple[int, tuple[str, str]]] = field(default_factory=list)
    references: Counter[tuple[str, str]] = field(default_factory=Counter)
    last: dict[str, tuple[int, ...]] = field(default_factory=dict)
    foreign_seen: bool = False

    def flag(self, code: str, ordinal: int) -> None:
        self.counts[code] += 1
        if len(self.examples) < 32:
            self.examples.append({"code": code, "mainParagraph": ordinal})

    def author_dates(self, text: str, ordinal: int) -> None:
        for outer in _PARENS.finditer(text):
            parts = re.split(r"[;؛]", outer[1])
            for part in parts:
                item = part.strip()
                pair = _AUTHOR_DATE.match(item)
                if pair:
                    key = _key(pair[1], pair[2])
                else:
                    date = _DATE.match(item)
                    before = text[max(0, outer.start() - 70) : outer.start()]
                    name = _NARRATIVE.search(before)
                    if not (date and name and len(parts) == 1):
                        continue
                    key = _key(name[1], date[1])
                if len(self.citations) >= _LIMIT:
                    self.counts["CANDIDATE_LIMIT"] += 1
                    return
                self.citations.append((ordinal, key))
                if text[max(0, outer.start() - 2) : outer.start()].rstrip().endswith(
                    ('"', "»", "”")
                ) and not _LOCATOR.search(item):
                    self.flag("QUOTATION_LOCATOR_REVIEW", ordinal)

    def entry(self, p: ParagraphNode, ordinal: int, text: str, notes: bool) -> None:
        numbered = bool(_NUMBER.match(text) or p.numbering)
        item = _NUMBER.sub("", text)
        if notes and item == "القران الكريم":
            self.counts["QURAN_ENTRY"] += 1
            if numbered:
                self.flag("QURAN_NUMBERED", ordinal)
            return
        entry = _ENTRY.match(item)
        if not notes and not entry:
            self.counts["UNCLASSIFIED_REFERENCE_PARAGRAPH"] += 1
            return
        if notes and entry:
            self.flag("PARENTHESIZED_YEAR_ENTRY_REVIEW", ordinal)
        if notes and not re.search("[،,]", item):
            self.counts["UNCLASSIFIED_REFERENCE_PARAGRAPH"] += 1
            return
        _indent(self, p, ordinal)
        if entry and not notes:
            self.references[_key(entry[1].strip(), entry[2])] += 1
        leading = re.split("[،,]", item, maxsplit=1)[0].strip()
        if re.match("[a-z]", leading):
            self.foreign_seen = True
            self.counts["LATIN_ENTRY_CANDIDATE"] += 1
            align = p.effective.alignment
            if align is None or align.value in ("start", "end"):
                self.counts["LEFT_ALIGNMENT_UNCONFIRMED"] += 1
            elif align.value != "left":
                self.flag("CHECK_FOREIGN_LEFT_ALIGNMENT", ordinal)
            key = tuple(map(ord, leading))
            group = "foreign"
        elif re.match("[\u0621-\u063a\u0641-\u064a]", leading):
            self.counts["ARABIC_ENTRY_CANDIDATE"] += 1
            if self.foreign_seen:
                self.flag("ARABIC_AFTER_FOREIGN", ordinal)
            if notes and not numbered:
                self.flag("CHECK_ARABIC_NUMBERING", ordinal)
            group = "ar"
            leading = re.sub(r"^(?:(?:ابن |ابو )?ال|ابن |ابو )", "", leading)
            if not leading or any(c not in _ORDER and c != " " for c in leading):
                self.counts["SORT_KEY_UNCERTAIN"] += 1
                self.last.pop(group, None)
                return
            key = tuple(_ORDER[c] for c in leading if c != " ")
        else:
            self.counts["SORT_KEY_UNCERTAIN"] += 1
            return
        if key < self.last.get(group, ()):
            self.flag(
                "CHECK_TITLE_ORDER" if notes and group == "ar" else "CHECK_AUTHOR_ORDER", ordinal
            )
        self.last[group] = key


# Chicago 18 examples are a comparison baseline, never a program assignment.
_CHICAGO = re.compile(r"^([^\d,،()]{2,80}) (" + _YEAR + r")(?=$|[،,])")
_CHICAGO_ENTRY = re.compile(
    r"^([^،,.]{2,100})(?:[،,] [^.]{1,100})?\. (" + _YEAR + r")(?:\.|(?<=\.)) "
)
_BIB_ENTRY = re.compile(r"^([^،,.]{2,100})[،,] [^.]{1,100}\. .{1,500}\b[0-9]{4}\b")
_SHORT_NOTE = re.compile(r"^[^،,]{2,60}[،,] .{1,160}[،,] [0-9]+(?:[-\u2013][0-9]+)?\.?$")
_FULL_NOTE = re.compile(r"[،,] .{1,300}\([^()]{0,120}\b[0-9]{4}\)")


def _indent(review: _Review, p: ParagraphNode, ordinal: int) -> None:
    # Both supplied IUG templates display 0.63 cm. Compare at that precision.
    value = p.effective.hanging_indent_points
    if value is None:
        review.counts["HANGING_INDENT_UNCONFIRMED"] += 1
    elif round(float(value.value) * 2.54 / 72, 2) == 0.63:
        review.counts["HANGING_INDENT_063_CM"] += 1
    else:
        review.flag("CHECK_HANGING_INDENT", ordinal)


def _chicago_entry(review: _Review, p: ParagraphNode, ordinal: int, text: str) -> None:
    if _ENTRY.match(text):
        review.flag("PARENTHESIZED_YEAR_ENTRY_REVIEW", ordinal)
        return
    entry = _CHICAGO_ENTRY.match(text)
    if entry:
        review.references[_key(entry[1], entry[2])] += 1
        review.counts["AUTHOR_DATE_ENTRY"] += 1
    else:
        entry = _BIB_ENTRY.match(text)
        if not entry:
            review.counts["UNCLASSIFIED_REFERENCE_PARAGRAPH"] += 1
            return
        review.counts["BIBLIOGRAPHY_ENTRY"] += 1
    _indent(review, p, ordinal)
    leading = entry[1]
    if leading.isascii() and leading.isalpha():
        key = tuple(map(ord, leading))
        if key < review.last.get("latin", ()):
            review.flag("CHECK_AUTHOR_ORDER", ordinal)
        review.last["latin"] = key


def _chicago_dates(review: _Review, ordinal: int, text: str) -> None:
    for outer in _PARENS.finditer(text):
        for part in re.split("[;؛]", outer[1]):
            item = part.strip()
            match = _CHICAGO.match(item)
            if match:
                if len(review.citations) >= _LIMIT:
                    review.counts["CANDIDATE_LIMIT"] += 1
                    return
                name = re.sub(r" (?:et al\.|واخرون)$", "", match[1])
                review.citations.append((ordinal, _key(name, match[2])))
            elif _AUTHOR_DATE.match(item):
                review.flag("COMMA_BEFORE_YEAR_REVIEW", ordinal)


def _chicago_notes(result: ReadResult) -> dict[str, Any]:
    model = result.model
    observations: dict[str, Any] = {}
    for story in (Story.FOOTNOTE, Story.ENDNOTE):
        ids = {pid for note in user_notes(model.notes, story) for pid in note.paragraph_ids}
        counts: Counter[str] = Counter()
        for p in model.paragraphs_in(story):
            if p.locator.node_id not in ids or not p.revision.visible_in_final:
                continue
            text = _fold(p.visible_text[:4000])
            if _FULL_NOTE.search(text):
                counts["fullNoteCandidates"] += 1
            elif _SHORT_NOTE.match(text):
                counts["shortNoteCandidates"] += 1
            elif text:
                counts["unclassifiedParagraphs"] += 1
        observations[story.value] = {"markers": _markers(result, story), "paragraphs": dict(counts)}
    return observations


def _chicago_report(result: ReadResult, profile: dict[str, Any]) -> dict[str, Any]:
    scan = _scan(result, notes=False, chicago=True)
    counts = scan["counts"]
    observed = _chicago_notes(result)
    by_date = scan["authorDateCandidates"] > 0
    by_note = any(
        n["paragraphs"].get("fullNoteCandidates") or n["paragraphs"].get("shortNoteCandidates")
        for n in observed.values()
    )
    focus = profile.get("chicagoReviewSystem")
    checks = ["CONFIRM_PROGRAM_SYSTEM_AND_EDITION"]
    if by_note and by_date:
        checks.append("BOTH_PATTERNS_OBSERVED")
    if focus == "author-date":
        if not by_date:
            checks.append("NO_PARENTHETICAL_DATE_OBSERVED")
        if not counts.get("AUTHOR_DATE_ENTRY"):
            checks.append("NO_PARSED_AUTHOR_DATE_ENTRIES")
    if focus == "notes-bibliography":
        if not by_note:
            checks.append("NO_PARSED_NOTE_CITATIONS")
        if not counts.get("BIBLIOGRAPHY_ENTRY"):
            checks.append("CHECK_BIBLIOGRAPHY_OR_EXCEPTION")
        for item in observed.values():
            markers = item["markers"]
            if markers.get("missingOrAmbiguousTarget"):
                checks.append("CHECK_NOTE_TARGET")
            if markers.get("markers", 0) != markers.get("superscript", 0):
                checks.append("CHECK_SUPERSCRIPT")
        checks.append("CHECK_FIRST_AND_SUBSEQUENT_NOTES")
    return {
        "exampleEdition": 18,
        "programEdition": None,
        "reviewSystem": focus,
        "observations": scan,
        "noteStories": observed,
        "manualChecks": list(dict.fromkeys(checks)),
    }


def _scan(result: ReadResult, notes: bool, *, chicago: bool = False) -> dict[str, Any]:
    review = _Review()
    in_list = False
    appendix = False
    rendered = {x.locator.node_id for x in result.context.reference_paragraphs if x.in_document}
    for ordinal, p in enumerate(result.model.paragraphs_in(Story.MAIN_DOCUMENT), 1):
        if not p.revision.visible_in_final or p.in_table or p.in_toc:
            continue
        raw = p.visible_text
        if len(raw) > result.context.limits.max_retained_text_chars:
            review.counts["LONG_PARAGRAPH_SKIPPED"] += 1
            continue
        text = _fold(raw)
        if not text:
            continue
        heading = text.rstrip(" :.")
        group = _GROUPS.get(re.sub(r"^(?:اولا|ثانيا) *: *", "", heading))
        if heading in _HEADINGS or group:
            in_list = True
            appendix = False
            review.counts["REFERENCE_HEADING"] += 1
            if group == "foreign":
                review.foreign_seen = True
            elif group == "ar" and review.foreign_seen:
                review.flag("ARABIC_SECTION_AFTER_FOREIGN", ordinal)
            continue
        if heading in {"الفهارس العامة", "الفهارس", "index", "indexes"} or re.fullmatch(
            r"(?:الملاحق|ملحق|appendix|appendices)"
            r"(?: [a-z0-9\u0621-\u063a\u0641-\u064a]{1,4})?(?::.*)?",
            heading,
        ):
            appendix = True
            in_list = False
        if appendix:
            continue
        if in_list and p.heading_level == 1:
            in_list = False
        explicit = p.style_id == "Bibliography" or p.locator.node_id in rendered
        if in_list or explicit:
            if review.counts["REFERENCE_PARAGRAPHS_SCANNED"] >= _LIMIT:
                review.counts["REFERENCE_LIMIT"] += 1
                continue
            review.counts["REFERENCE_PARAGRAPHS_SCANNED"] += 1
            if chicago:
                _chicago_entry(review, p, ordinal, text)
            else:
                review.entry(p, ordinal, text, notes)
        elif chicago:
            _chicago_dates(review, ordinal, text)
        elif not notes:
            review.author_dates(text, ordinal)
            for bracket in re.findall(r"\[([^\[\]]{1,150})\]", text):
                if re.fullmatch(r"[\u0621-\u063a\u0641-\u064a ]{2,50}: *[0-9]{1,3}", bracket):
                    review.counts["VERSE_FORMAT_CANDIDATE"] += 1
                elif re.fullmatch(
                    r"[^0-9]{2,100} [0-9]{1,4}/[0-9]{1,5}(?:: *[0-9]{1,6})?", bracket
                ):
                    review.counts["HADITH_FORMAT_CANDIDATE"] += 1
    for position, key in review.citations:
        n = review.references[key]
        if n == 1:
            review.counts["SINGLE_AUTHOR_DATE_CANDIDATE"] += 1
        elif n:
            review.flag("MULTIPLE_REFERENCE_CANDIDATES", position)
        else:
            review.flag("NO_PARSED_REFERENCE_CANDIDATE", position)
    return {
        "counts": dict(review.counts),
        "examples": review.examples,
        "exampleLimit": 32,
        "authorDateCandidates": len(review.citations) if not notes else None,
        "parsedAuthorDateEntries": review.references.total() if not notes else None,
    }


def _restart(package: DocxPackage, result: ReadResult) -> dict[str, int]:
    qn = result.context.namespaces.qn
    main = package.main_document_part()
    links = package.relationships_of(main).of_kind(REL_SETTINGS)

    def declared(root: Element | None, inherited: str) -> str:
        if root is None:
            return inherited
        nodes = root.findall(qn("w:footnotePr") + "/" + qn("w:numRestart"))
        if not nodes:
            return inherited
        value = nodes[0].get(qn("w:val"))
        if len(nodes) != 1 or value not in ("eachPage", "eachSect", "continuous"):
            return "unknown"
        return value

    settings = package.parse_optional_part(links[0].part_name) if len(links) == 1 else None
    default = declared(settings, "unknown")
    body = package.parse_part(main).find(qn("w:body"))
    if body is None:
        return {"unknown": 1}
    sections = body.findall("/".join(map(qn, ("w:p", "w:pPr", "w:sectPr"))))
    counts = Counter(declared(s, default) for s in sections)
    counts[declared(body.find(qn("w:sectPr")), default)] += 1
    return dict(counts)


def _markers(result: ReadResult, story: Story = Story.FOOTNOTE) -> dict[str, int]:
    """Direct run markers only. Footnote IDs are relationship keys, never page numbers."""
    qn = result.context.namespaces.qn
    elements = result.context.elements or {}
    targets = Counter(n.note_id for n in user_notes(result.model.notes, story))
    marker = qn("w:footnoteReference" if story == Story.FOOTNOTE else "w:endnoteReference")
    counts: Counter[str] = Counter()
    for p in result.model.paragraphs_in(Story.MAIN_DOCUMENT):
        if not p.revision.visible_in_final or p.in_toc:
            continue
        runs = [r for r in p.runs if r.visible]
        for index, run in enumerate(runs):
            located = elements.get(run.locator.node_id)
            if not located:
                continue
            for ref in located[1].findall(marker):
                counts["markers"] += 1
                target = ref.get(qn("w:id"))
                if not target or targets[target] != 1:
                    counts["missingOrAmbiguousTarget"] += 1
                align = run.effective.vertical_alignment
                if align and align.value == "superscript":
                    counts["superscript"] += 1
                if (
                    index
                    and index + 1 < len(runs)
                    and runs[index - 1].text.endswith("(")
                    and runs[index + 1].text.startswith(")")
                ):
                    counts["adjacentParentheses"] += 1
    return dict(counts)


def _notes(model: StructuralModel) -> dict[str, int]:
    footnotes = user_notes(model.notes, Story.FOOTNOTE)
    ids = {pid for n in footnotes for pid in n.paragraph_ids}
    counts: Counter[str] = Counter()
    for p in model.paragraphs_in(Story.FOOTNOTE):
        if p.locator.node_id not in ids or not p.revision.visible_in_final:
            continue
        text = _fold(p.visible_text[:4000])
        if text:
            counts["nonemptyParagraphs"] += 1
            if _LOCATOR.search(text):
                counts["locatorCandidates"] += 1
            if re.search(r"المرجع السابق|المصدر السابق|\bibid\b", text):
                counts["repeatedSourceCandidates"] += 1
    return {
        "footnotes": len(footnotes),
        "endnotes": len(user_notes(model.notes, Story.ENDNOTE)),
        **counts,
    }


def review_citations(data: bytes, result: ReadResult, profile: dict[str, Any]) -> dict[str, Any]:
    """Reuse the final-view walk. Isolate source discovery from calibration warnings."""
    context = result.context
    notes = profile.get("citationSystem") == "FOOTNOTES"
    report: dict[str, Any] = {
        "status": "REVIEW_REQUIRED",
        "compliance": "NOT_EVALUATED",
        "guide": profile.get("guide"),
        "notes": _notes(result.model),
    }
    package = DocxPackage.open(io.BytesIO(data), context.limits, WarningCollector(context.limits))
    try:
        analysis = build_citation_analysis(
            CitationEvidenceInput(
                tuple(context.citation_fields),
                tuple(context.bibliography_fields),
                tuple(context.reference_paragraphs),
                discover_source_store(package, package.main_document_part()),
                stories_incomplete=context.warnings.has(WarningCode.PART_UNREADABLE),
            )
        )
        if notes:
            report["sectionRestartSettings"] = _restart(package, result)
            report["footnoteMarkers"] = _markers(result)
    finally:
        package.close()
    summary = analysis["summary"]
    report["word"] = {
        k: summary[k]
        for k in (
            "nativeCitationCount",
            "bibliographySourceCount",
            "linkedCitationCount",
            "ambiguousCitationCount",
            "unresolvedCitationCount",
            "observedReferenceCount",
            "referenceRegionObserved",
            "truncationFlags",
        )
    }
    report["word"]["coverage"] = analysis["coverage"]
    report["word"]["citationStories"] = dict(
        Counter(c["location"]["story"] for c in analysis["citations"])
    )
    pending = []
    if any(
        c["status"] != "COMPLETE" for c in analysis["coverage"] if c["domain"].startswith("NATIVE_")
    ):
        pending.append("PARTIAL_NATIVE_EVIDENCE")
    if summary["ambiguousCitationCount"] or summary["unresolvedCitationCount"]:
        pending.append("CHECK_WORD_SOURCE_LINKS")
    if summary["nativeCitationCount"] and not summary["referenceRegionObserved"]:
        pending.append("NO_WORD_BIBLIOGRAPHY_FIELD")
    if profile["status"] != "GUIDE_IDENTIFIED":
        pending.append(profile["reason"])
        if profile.get("expectedStyle") == "CHICAGO":
            report["chicago"] = _chicago_report(result, profile)
    else:
        report["candidates"] = _scan(result, notes)
        pending.extend(profile.get("conflicts", []))
        if notes:
            pending.extend(
                [
                    "RENDERED_PAGE_SEQUENCE",
                    "SUPERSCRIPT_PARENTHESES",
                    "SOURCE_TYPE_AND_NOTE_CONTENT",
                ]
            )
            if report["footnoteMarkers"].get("missingOrAmbiguousTarget"):
                pending.append("CHECK_MARKER_TARGET")
            if not report["notes"]["footnotes"]:
                pending.append("NO_NATIVE_FOOTNOTES_OBSERVED")
            if set(report["sectionRestartSettings"]) != {"eachPage"}:
                pending.append("CHECK_FOOTNOTE_RESTART")
        else:
            pending.extend(["QUOTATION_CONTEXT", "AUTHOR_IDENTITY_AND_EXCEPTIONS"])
        counts = report["candidates"]["counts"]
        if not counts.get("ARABIC_ENTRY_CANDIDATE") and not counts.get("LATIN_ENTRY_CANDIDATE"):
            pending.append("NO_RECOGNIZED_ENTRIES")
    report["manualChecks"] = pending
    return report
