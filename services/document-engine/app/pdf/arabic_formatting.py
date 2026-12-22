"""Read-only IUG Arabic PDF layout screening. Never grade meaning or trust extracted digits."""

from __future__ import annotations

import json
import math
import re
import unicodedata
from contextlib import closing
from typing import Any

import pypdfium2 as pdfium
import pypdfium2.raw as raw

from app.pdf.analyzer import verify_source
from app.pdf.arabic_labels import LabelReader
from app.pdf.arabic_pagination import Entry, entries, footer, pagination
from app.pdf.destinations import MAX_LINK_ANNOTATIONS
from app.pdf.errors import PdfAnalysisError, PdfFailure
from app.pdf.extract import _vertical_scale
from app.pdf.formatting import INK, PT, _link_rows, third_page_is_blank
from app.pdf.inspect import open_document, read_page_attributes
from app.pdf.limits import PdfLimits
from app.pdf.pagination import IUG_AR, ArabicNumberingPolicy, PageEvidence

MARGINS = {"left": 30, "right": 35, "top": 30, "bottom": 30}
SCALE = 2.75
CAPTION = re.compile(r"\)\s*جدول(?!\w)|(?<!\w)جدول\s*\(")


def _section(heading: str, previous: str, linked: bool) -> str:
    words = set(heading.replace("ـ", "").replace("األ", "الأ").split())
    if linked and words == {"الفهرس"}:
        return "contents"
    if "فهرس" in words:
        for word, section in (
            ("المحتويات", "contents"),
            ("الجداول", "tables"),
            ("الأشكال", "figures"),
        ):
            if word in words:
                return section
    if previous in {"contents", "tables", "figures"}:
        if linked:
            return previous
        previous = "unclassified"
    if "الفصل" in words and len(words) <= 4:
        return "body"
    if words == {"الفهارس", "العامة"}:
        return "general_indexes"
    if words & {"المراجع", "والمراجع"} and len(words) <= 5:
        return "references"
    if words & {"الملاحق", "المالحق"} and len(words) <= 3:
        return "appendix"
    return previous


def _after_index(previous: str, linked: bool, kind: object, had_letters: bool) -> bool:
    # A numeric-looking glyph alone is insufficient evidence of a section change.
    return (
        had_letters
        and previous in {"contents", "tables", "figures"}
        and not linked
        and kind == "numericCandidate"
    )


def _geometry(page: Any, limits: PdfLimits, footer: str) -> dict[str, Any]:
    w, h = page.get_size()
    if not (math.isfinite(w + h) and w >= 150 and h >= 200):
        return {"review": ["UNSUPPORTED_BOX"]}
    if math.ceil(w * SCALE) * math.ceil(h * SCALE) > limits.max_render_pixels:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "render pixel limit")
    with closing(page.render(scale=SCALE, grayscale=True, draw_annots=False)) as bitmap:
        ink = bitmap.to_pil().point(INK)
    cut = round((h - 75) * SCALE)
    foot = ink.crop((0, cut, ink.width, ink.height)).getbbox()
    center = ink.crop(
        (
            round((w / 2 - 55) * SCALE),
            round((h - 68) * SCALE),
            round((w / 2 + 55) * SCALE),
            ink.height,
        )
    ).getbbox()
    label_ink = (
        None
        if center and (center[2] - center[0] > 65 * SCALE or center[3] - center[1] > 25 * SCALE)
        else bool(center)
    )
    out: dict[str, Any] = {
        "_labelInk": label_ink,
        "a4": abs(w - 210 * PT) <= 0.5 and abs(h - 297 * PT) <= 0.5,
        "review": [],
    }
    if foot:
        clean = unicodedata.normalize("NFKC", footer).strip()
        letter = bool(re.fullmatch("[ء-غف-ي]", clean))
        numeric = bool(re.fullmatch(r"[0-9\u0660-\u0669\u06f0-\u06f9.]{1,6}", clean))
        if (
            (letter or numeric)
            and foot[2] - foot[0] < 65 * SCALE
            and foot[3] - foot[1] < 25 * SCALE
        ):
            # Center of the Arabic text area lies 2.5 mm left of page center.
            center = (foot[0] + foot[2]) / (2 * SCALE)
            out["footerOffsetMm"] = round((center - (w - 5 * PT) / 2) / PT, 3)
            out["footerKind"] = "letter" if letter else "numericCandidate"
            if abs(out["footerOffsetMm"]) > 1 + 25.4 / (72 * SCALE):
                out["review"].append("FOOTER_ALIGNMENT")
        else:
            out["review"].append("FOOTER_GEOMETRY")
            cut = ink.height
    else:
        out["footerKind"] = "absent"
    bounds = ink.crop((0, 0, ink.width, cut)).getbbox()
    if not bounds:
        out["review"].append("NO_BODY_INK")
        return out
    x, y, r, b = (v / SCALE for v in bounds)
    out["visibleMm"] = {
        side: round(value / PT, 3)
        for side, value in zip(MARGINS, (x, w - r, y, h - b), strict=True)
    }
    return out


def _small_type(text: Any, count: int) -> dict[str, Any]:
    # A candidate may be a superscript, note or equation. No automatic table verdict.
    minimum = math.inf
    small = 0
    for i in range(count):
        size = raw.FPDFText_GetFontSize(text.raw, i)
        if size <= 0:
            continue
        code = raw.FPDFText_GetUnicode(text.raw, i)
        if not 0 < code <= 0x10FFFF or not chr(code).isalnum():
            continue
        effective = size * float(_vertical_scale(text, i))
        if effective < 10.9 and text.get_charbox(i)[1] > 75:
            minimum = min(minimum, effective)
            small += 1
    return {"minSizePt": round(minimum, 2), "smallGlyphs": small} if small else {}


def inspect_arabic(
    data: bytes,
    *,
    expected_sha256: str,
    document_id: str,
    limits: PdfLimits | None = None,
    numbering: ArabicNumberingPolicy = IUG_AR,
) -> dict[str, object]:
    """Use run_isolated(iug_ar_formatting=True) for untrusted input."""
    del document_id
    verify_source(data, expected_sha256)
    limits = limits or PdfLimits.default()
    if len(data) > limits.max_bytes:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "byte limit")
    measurements: list[dict[str, Any]] = []
    issues: list[dict[str, Any]] = []
    reader = LabelReader(limits)
    evidence: list[PageEvidence] = []
    rows: list[Entry] = []
    remaining = limits.max_text_chars
    section = "unclassified"
    had_letters = False
    with open_document(data) as pdf:
        if not 0 < len(pdf.pages) <= limits.max_pages:
            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "page limit")
        attrs = read_page_attributes(pdf)
        if sum(a.annotation_count for a in attrs) > MAX_LINK_ANNOTATIONS:
            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "annotation limit")
        numbers = {p.objgen: i for i, p in enumerate(pdf.pages, 1)}
        with closing(pdfium.PdfDocument(data)) as doc:
            if len(doc) != len(attrs):
                raise PdfAnalysisError(PdfFailure.DOCUMENT_INVALID, "page count disagreement")
            for i, attr in enumerate(attrs):
                item: dict[str, Any] = {"page": i + 1}
                measurements.append(item)
                evidence.append(PageEvidence(None, eligible=False))
                with closing(doc[i]) as page:
                    if attr.user_unit != 1 or page.get_rotation() or page.get_bbox()[:2] != (0, 0):
                        item["review"] = ["UNSUPPORTED_GEOMETRY"]
                        section = "unclassified"
                        continue
                    w, h = page.get_size()
                    if i == 2:
                        item["blank"] = third_page_is_blank(page, limits)
                        if item["blank"] is True:
                            item["section"] = "requiredBlank"
                            item["a4"] = abs(w - 210 * PT) <= 0.5 and abs(h - 297 * PT) <= 0.5
                            item["review"] = [] if item["a4"] else ["CHECK_PAGE_SIZE"]
                            continue
                        if item["blank"] is False:
                            issues.append({"page": 3, "code": "THIRD_PAGE_NOT_BLANK"})
                    with closing(page.get_textpage()) as text:
                        count = text.count_chars()
                        if not 0 <= count <= remaining:
                            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "text limit")
                        remaining -= count
                        item.update(_geometry(page, limits, text.get_text_bounded(0, 0, w, 75)))
                        body = unicodedata.normalize(
                            "NFKC", text.get_text_bounded(0, 75, w, h)
                        ).strip()
                        first = body.splitlines()[0] if body else ""
                        links = _link_rows(pdf.pages[i], numbers)
                        targets = [link[3] for link in links]
                        previous = section
                        section = _section(first, previous, bool(targets))
                        if section == "unclassified" and _after_index(
                            previous, bool(targets), item.get("footerKind"), had_letters
                        ):
                            section = "body"
                            item["review"].append("VERIFY_SECTION_START")
                        if (
                            section == "unclassified"
                            and len(targets) >= 3
                            and body.count("..") >= 3
                            and item.get("footerKind") == "letter"
                        ):
                            section = "contents"
                            item["indexSource"] = "LEADERS_AND_LINKS"
                        had_letters |= item.get("footerKind") == "letter"
                        labels = reader.read(pdf.pages[i], w, index=bool(links))
                        fact = footer(labels, w, item, body)
                        if (
                            not numbering.count_dividers
                            and not fact.label
                            and len(body.splitlines()) <= 4
                            and not fact.divider
                        ):
                            # An unreadable short heading could be an excluded divider.
                            fact = PageEvidence(None, eligible=False)
                        evidence[i] = fact
                        if fact.label:
                            item["number"] = fact.label
                        item["section"] = section
                        if section in {"contents", "tables", "figures"}:
                            item["linkTargets"] = targets
                            item["leaderCount"] = sum(".." in s for s in body.splitlines())
                            found = entries(i + 1, section, links, labels)
                            rows.extend(found)
                            if not found or any(not entry.printed for entry in found):
                                item["review"].append("INSUFFICIENT_INDEX_EVIDENCE")
                        if section in {"body", "tables"}:
                            item["tableMarkers"] = len(CAPTION.findall(body))
                        if section == "body":
                            item.update(_small_type(text, count))
                            if "minSizePt" in item:
                                item["review"].append("CHECK_SMALL_TYPE_CONTEXT")
                    if item.get("a4") is False:
                        item["review"].append("CHECK_PAGE_SIZE")
                    sides = [
                        k
                        for k, v in item.get("visibleMm", {}).items()
                        if v + 25.4 / (72 * SCALE) < MARGINS[k] - 0.5
                    ]
                    if sides:
                        item["shortInsets"] = sides
                        if (
                            section == "body"
                            and item.get("a4")
                            and item.get("footerKind") == "numericCandidate"
                        ):
                            issues.append({"page": i + 1, "code": "VISIBLE_INSET", "sides": sides})
                        else:
                            item["review"].append("CHECK_SECTION_MARGINS")
    if len(measurements) < 3:
        issues.append({"code": "THIRD_PAGE_MISSING", "page": 3})
    for item in measurements:
        if item.get("section") == "unclassified":
            item["review"].append("UNCLASSIFIED_SECTION")
    numbering_result = pagination(evidence, rows, numbering, issues)
    if numbering_result["numberingStatus"] == "MATCH" and any(
        "INSUFFICIENT_INDEX_EVIDENCE" in m["review"] for m in measurements
    ):
        numbering_result["numberingStatus"] = "UNRESOLVED"
    out: dict[str, object] = {
        "profile": "IUG_AR_PDF_LAYOUT_V1",
        "scope": "FORMATTING_ONLY",
        "pageCount": len(measurements),
        "sourceSha256": expected_sha256.lower(),
        "measurements": measurements,
        "issues": issues,
        "status": "REVIEW_REQUIRED",
        "notEvaluated": ["CONTENT", "WORD_STYLE_SETTINGS", "LINK_TEXT"],
        **numbering_result,
    }
    if len(json.dumps(out)) > limits.max_artifact_bytes:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "result limit")
    return out
