"""Read-only IUG English PDF layout measurements, isolated from semantic analysis.

Only structural labels, coordinates and counts can leave the worker. No title,
author, citation values, links, metadata or arbitrary page text are returned.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from collections import Counter
from contextlib import closing
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pikepdf
import pypdfium2 as pdfium

from app.pdf.analyzer import verify_source
from app.pdf.destinations import MAX_LINK_ANNOTATIONS
from app.pdf.errors import PdfAnalysisError, PdfFailure
from app.pdf.extract import _text_state_size, _vertical_scale
from app.pdf.inspect import open_document, read_features, read_page_attributes
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits
from app.pdf.pagination import (
    IUG_EN,
    ArabicNumberingPolicy,
    Inference,
    NumberingPolicy,
    PageEvidence,
    expected_numbers,
    resolve_numbers,
)

PT = 72 / 25.4
SCALE = 2
# Visible ink, not the extent of a space or an image's white padding.
INK = [255 if x < 196 else 0 for x in range(256)]
LABEL = r"(?:[1-9][0-9]{0,4}|[IVXLCDMivxlcdm]{1,12})"
LEADER = re.compile(r"\.\s*(" + LABEL + r")\s*$")
ITEM = re.compile(r"^(Figure|Table)\s*(?:[0-9]{1,4})?[()]([0-9]{1,4}\.[0-9]{1,4})\)")
HEADINGS = {
    "Table of Contents": "contents",
    "List of Figures": "figures",
    "List of Tables": "tables",
}
SIDES = {"left": 35, "right": 30, "top": 30, "bottom": 30}


@dataclass
class Sheet:
    number: int
    label: str | None = None
    center_offset_mm: float | None = None
    insets: dict[str, float] = field(default_factory=dict)
    caption_sizes: dict[str, float | None] = field(default_factory=dict)
    captions: list[str] = field(default_factory=list)
    index: str | None = None
    rows: list[tuple[str | None, str]] = field(default_factory=list)
    targets: list[int | None] = field(default_factory=list)
    reference_starts: int | None = None
    reviews: list[str] = field(default_factory=list)
    size_ok: bool | None = None
    blank_required: bool | None = None
    divider: bool = False
    introduction: bool = False
    footer_band: float = 75
    row_lengths: list[int] = field(default_factory=list)
    blocked: bool = False
    weak_rows: set[int] = field(default_factory=set)


def _link_rows(page: Any, numbers: dict[Any, int]) -> list[tuple[float, float, float, int | None]]:
    """Take only explicit page destinations. Never follow URLs or infer unresolved targets."""
    rows: list[tuple[float, float, float, int | None]] = []
    for annotation in page.obj.get("/Annots", []):
        if str(annotation.get("/Subtype")) != "/Link":
            continue
        rect = annotation.get("/Rect")
        if not isinstance(rect, pikepdf.Array) or len(rect) != 4:
            return []
        top = max(float(rect[1]), float(rect[3]))
        dest = annotation.get("/Dest")
        action = annotation.get("/A")
        if action is not None:
            dest = action.get("/D") if str(action.get("/S")) == "/GoTo" else None
        target = None
        if isinstance(dest, pikepdf.Array) and len(dest) >= 2:
            target = numbers.get(getattr(dest[0], "objgen", None))
        rows.append(
            (top, min(float(rect[1]), float(rect[3])), min(float(rect[0]), float(rect[2])), target)
        )
    if len({row[0] for row in rows}) != len(rows):
        return []
    return sorted(rows, key=lambda row: -row[0])


def _links(page: Any, numbers: dict[Any, int]) -> list[int | None]:
    return [row[-1] for row in _link_rows(page, numbers)]


def third_page_is_blank(page: Any, limits: PdfLimits) -> bool | None:
    """Check the entire third physical sheet, including visible marks and footer."""
    w, h = page.get_size()
    if not (math.isfinite(w + h) and w >= 150 and h >= 200):
        return None
    scale = 2.5
    if math.ceil(w * scale) * math.ceil(h * scale) > limits.max_render_pixels:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "render pixel limit")
    with closing(page.render(scale=scale, draw_annots=True)) as bitmap:
        return all(lo == 255 for lo, _ in bitmap.to_pil().convert("RGB").getextrema())


def _ink(page: Any, sheet: Sheet, limits: PdfLimits) -> None:
    w, h = page.get_size()
    if not (math.isfinite(w) and math.isfinite(h) and w > 0 and h > 0) or (
        math.ceil(w * SCALE) * math.ceil(h * SCALE) > limits.max_render_pixels
    ):
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "render pixel limit")
    with closing(page.render(scale=SCALE, grayscale=True, draw_annots=False)) as bitmap:
        ink = bitmap.to_pil().point(INK)
    # Isolate the footer only when its label is independently readable.
    cut = round((h - sheet.footer_band) * SCALE) if sheet.label else ink.height
    if sheet.label:
        foot = ink.crop((0, cut, ink.width, ink.height)).getbbox()
        if foot and (foot[2] - foot[0]) / SCALE < 65 and (foot[3] - foot[1]) / SCALE < 25:
            center = (foot[0] + foot[2]) / (2 * SCALE)
            sheet.center_offset_mm = round((center - (w + 5 * PT) / 2) / PT, 3)
        else:
            sheet.reviews.append("FOOTER_GEOMETRY")
    bounds = ink.crop((0, 0, ink.width, cut)).getbbox()
    if not bounds:
        sheet.reviews.append("FOOTER_ONLY" if sheet.label else "EMPTY_OR_LOW_CONTRAST")
        return
    x, y, right, bottom = (a / SCALE for a in bounds)
    sheet.insets = {
        side: round(value / PT, 3)
        for side, value in zip(SIDES, (x, w - right, y, h - bottom), strict=True)
    }


def _reference_layout(text: Any, limits: PdfLimits) -> int:
    """Count left-edge lines of a hanging layout, never infer a bibliographic record."""
    count = text.count_rects()
    if count > limits.max_objects_per_page:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "rectangle limit")
    # Group fragments into visual lines before considering the left edge.
    rects = sorted(
        (float(y), float(x)) for i in range(count) for x, y, _, _ in [text.get_rect(i)] if y > 75
    )
    starts: list[tuple[float, float]] = []
    for y, x in rects:
        if not starts or y - starts[-1][0] > 3:
            starts.append((y, x))
        else:
            starts[-1] = (starts[-1][0], min(starts[-1][1], x))
    return sum(abs(x - 35 * PT) <= 2 for _, x in starts)


def _caption_size(text: Any, marker: str) -> float | None:
    """Only a uniquely located caption label has a measurable style in this profile."""
    with closing(text.search(marker, match_case=True)) as search:
        found = search.get_next()
        if found is None or search.get_next() is not None:
            return None
    start, length = found
    sizes = set()
    for index in range(start, start + length):
        if text.get_text_range(index, 1).isspace():
            continue
        size = _text_state_size(text, index)
        if size is None:
            return None
        sizes.add(round(float(size * _vertical_scale(text, index)), 2))
    return sizes.pop() if len(sizes) == 1 else None


def _raised_footer(text: Any, sheet: Sheet, w: float, limits: PdfLimits) -> None:
    # Some Word sections put the footer just above (or across) the 75 pt cut.
    # Only widen it for a single centered, isolated native decimal label.
    candidate = text.get_text_bounded(0, 0, w, 88).strip()
    if not re.fullmatch(r"[1-9][0-9]{0,4}", candidate):
        return
    count = text.count_rects()
    if count > limits.max_objects_per_page:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "rectangle limit")
    bottom = [rect for i in range(count) if (rect := text.get_rect(i))[1] < 88]
    if len(bottom) == 1:
        x, y, right, top = bottom[0]
        if 68 <= y < top <= 88 and abs((x + right - w) / 2) <= 24 and right - x < 65:
            sheet.footer_band = 88
            sheet.label = candidate
        elif not sheet.label:
            sheet.blocked = True


def _group_targets(sheet: Sheet, targets: list[int | None]) -> list[int | None]:
    """A wrapped entry must link every fragment to the same physical page."""
    if sum(sheet.row_lengths) != len(targets):
        return []
    result = []
    start = 0
    for length in sheet.row_lengths:
        group = targets[start : start + length]
        if length > 1 and (None in group or len(set(group)) != 1):
            return []
        result.append(group[0])
        start += length
    return result


def _read_sheet(
    page: Any,
    sheet: Sheet,
    limits: PdfLimits,
    remaining: int,
    previous: str | None,
    references: bool,
) -> tuple[int, bool]:
    w, h = page.get_size()
    if not (w >= 150 and h >= 200 and math.isfinite(w + h)):
        sheet.reviews.append("UNSUPPORTED_BOX")
        return remaining, False
    sheet.size_ok = abs(w - 210 * PT) <= 0.5 and abs(h - 297 * PT) <= 0.5
    with closing(page.get_textpage()) as text:
        count = text.count_chars()
        if count < 0 or count > remaining:
            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "text limit")
        label = text.get_text_bounded(0, 0, w, 75).strip()
        if re.fullmatch(LABEL, label):
            sheet.label = label
        if not label or label.isdecimal():
            _raised_footer(text, sheet, w, limits)
        if not sheet.label and sheet.number > 1:
            sheet.blocked = sheet.blocked or bool(label)
            sheet.reviews.append("FOOTER_UNREADABLE")
        lines = [
            s.strip()
            for s in text.get_text_bounded(0, sheet.footer_band, w, h).splitlines()
            if s.strip()
        ]
        heading = lines[0] if lines else ""
        if 1 <= len(lines) <= 4:
            sheet.divider = bool(
                re.fullmatch(r"Chapter\s+\d{1,3}", heading, re.I)
                or heading in {"References", "Bibliography", "Appendix", "Appendices"}
            )
            sheet.introduction = bool(
                re.fullmatch(r"Chapter\s+1", heading, re.I)
                and len(lines) > 1
                and lines[1].casefold() == "introduction"
            )
        if heading in {"References", "Bibliography"}:
            references = True
        elif heading in {"Appendix", "Appendices"} or heading.startswith("Appendix "):
            references = False
        if references:
            sheet.reference_starts = _reference_layout(text, limits)
        rows: list[tuple[str | None, str]] = []
        index = HEADINGS.get(heading)
        possible_index = index or previous
        pending = 0
        pending_key = None
        for line in lines[int(index is not None) :]:
            item = ITEM.match(line)
            key = " ".join(item.groups()) if item else None
            leader = LEADER.search(line)
            if not leader and item and index in {"tables", "figures"}:
                # A long linked caption may leave room for only a space.
                leader = re.search(r"\s([1-9][0-9]{0,4})$", line)
                if leader:
                    sheet.weak_rows.add(len(rows) + 1)
            if (
                item
                and not leader
                and heading not in HEADINGS
                and line[item.end() :].lstrip().startswith(":")
            ):
                key = " ".join(item.groups())
                if len(sheet.captions) >= 100:
                    raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "caption limit")
                sheet.captions.append(key)
                # Alternative field/parenthesis forms identify destinations only.
                # Keep the existing font check limited to canonical markers.
                if re.match(r"^(Figure|Table)\s*\(", item[0]):
                    size = _caption_size(text, item[0])
                    sheet.caption_sizes[key] = size if sheet.captions.count(key) == 1 else None
                elif key in sheet.caption_sizes:
                    sheet.caption_sizes[key] = None
            elif leader:
                if pending and key:
                    sheet.reviews.append("INDEX_ROWS_INCOMPLETE")
                rows.append((pending_key or key, leader[1]))
                sheet.row_lengths.append(pending + 1)
                pending, pending_key = 0, None
            elif possible_index:
                pending += 1
                if pending > 1 and key:
                    sheet.reviews.append("INDEX_ROWS_INCOMPLETE")
                pending_key = pending_key or key
        sheet.index = index or (previous if rows and not pending else None)
        if sheet.index:
            sheet.rows = rows
            if not rows or pending or sum(sheet.row_lengths) != len(lines) - int(index is not None):
                sheet.reviews.append("INDEX_ROWS_INCOMPLETE")
    _ink(page, sheet, limits)
    return remaining - count, references


def _indexes(sheets: list[Sheet], inferred: dict[int, Inference]) -> list[dict[str, Any]]:
    results = []
    labels = Counter(s.label for s in sheets if s.label)
    captions = Counter(key for s in sheets for key in s.captions)
    for s in sheets:
        if not s.index:
            continue
        if len(s.rows) != len(s.targets) or "INDEX_ROWS_INCOMPLETE" in s.reviews:
            s.reviews.append("INDEX_LINK_COVERAGE")
            continue
        for i, ((key, printed), target) in enumerate(zip(s.rows, s.targets, strict=True), 1):
            actual = sheets[target - 1] if target else None
            status = "REVIEW"
            estimate = inferred.get(target) if target else None
            number = estimate.label if estimate else None
            if actual and actual.label and labels[actual.label] == 1:
                number = actual.label
            if actual and number:
                if s.index == "contents" and (estimate or printed == number):
                    status = "MATCH" if printed == number else "MISMATCH"
                elif (
                    key
                    and key.startswith({"tables": "Table ", "figures": "Figure "}.get(s.index, "!"))
                    and captions[key] == 1
                    and key in actual.captions
                ):
                    status = "MATCH" if number == printed else "MISMATCH"
            # A bare trailing number could belong to a title. Only accept it
            # with positive confirmation from both destination and caption.
            if i in s.weak_rows and status != "MATCH":
                status = "REVIEW"
                number = None
                estimate = None
            results.append(
                {
                    "index": s.index,
                    "page": s.number,
                    "row": i,
                    "item": key,
                    "printed": printed,
                    "targetPage": target,
                    "footer": actual.label if actual else None,
                    "resolvedNumber": number,
                    "numberSource": estimate.method
                    if estimate
                    else ("PRINTED" if number else None),
                    "anchors": list(estimate.anchors) if estimate else [],
                    "numberStatus": (
                        ("MATCH" if number == printed else "MISMATCH") if number else "UNRESOLVED"
                    ),
                    "status": status,
                }
            )
    return results


def _report(sheets: list[Sheet], policy: NumberingPolicy) -> dict[str, Any]:
    issues: list[dict[str, Any]] = []
    review: list[dict[str, Any]] = []
    offsets = []
    evidence = [
        PageEvidence(
            s.label,
            s.divider,
            s.introduction,
            not s.blocked
            and not s.blank_required
            and s.size_ok is not None
            and not set(s.reviews).intersection(
                {"UNSUPPORTED_GEOMETRY", "EMPTY_OR_LOW_CONTRAST", "FOOTER_GEOMETRY"}
            ),
        )
        for s in sheets
    ]
    body, inferred = resolve_numbers(evidence, policy)
    expected = expected_numbers(evidence, body, policy)
    if body is None:
        review.append({"code": "BODY_START_UNRESOLVED"})
    indexes = _indexes(sheets, inferred)
    for s in sheets:
        estimate = inferred.get(s.number)
        review.extend(
            {"code": c, "page": s.number}
            for c in s.reviews
            if not (estimate and s.divider and c == "FOOTER_UNREADABLE")
        )
        if s.size_ok is False:
            issues.append({"code": "NOT_A4", "page": s.number})
        if s.number == 3:
            if s.blank_required is False:
                issues.append({"code": "THIRD_PAGE_NOT_BLANK", "page": 3})
            if s.blank_required is True:
                continue
        if s.center_offset_mm is not None and abs(s.center_offset_mm) > 1:
            offsets.append({"page": s.number, "mm": s.center_offset_mm})
        if body and s.number >= body:
            required = str(expected[s.number]) if s.number in expected else None
            if (estimate.label if estimate else s.label) != required:
                review.append({"code": "PAGE_SEQUENCE", "page": s.number})
            for side, mm in s.insets.items():
                # The last visible pixel can extend one raster cell past the ink.
                if mm + 1 / (PT * SCALE) < SIDES[side] - 0.5:
                    destination = issues if s.label and s.size_ok and not s.reviews else review
                    destination.append(
                        {
                            "code": "VISIBLE_INSET",
                            "page": s.number,
                            "side": side,
                            "measuredMm": mm,
                            "requiredMm": SIDES[side],
                        }
                    )
    if len(sheets) < 3:
        issues.append({"code": "THIRD_PAGE_MISSING", "page": 3})
    if offsets:
        issues.append({"code": "FOOTER_OFFSET", "locations": offsets})
    for sheet in sheets:
        for key, size in sheet.caption_sizes.items():
            if size is None:
                review.append(
                    {"code": "CAPTION_FONT_UNRESOLVED", "page": sheet.number, "item": key}
                )
            elif abs(size - 12) > 0.1:
                issues.append(
                    {
                        "code": "CAPTION_FONT_SIZE",
                        "page": sheet.number,
                        "item": key,
                        "measuredPt": size,
                        "requiredPt": 12,
                    }
                )
    for row in indexes:
        if row["status"] != "MATCH":
            destination = issues if row["status"] == "MISMATCH" else review
            destination.append(
                {"code": "INDEX_PAGE" if destination is issues else "INDEX_UNVERIFIED", **row}
            )
    for kind in HEADINGS.values():
        if not any(s.index == kind for s in sheets):
            review.append({"code": "INDEX_UNOBSERVED", "index": kind})
    return {
        "profile": "IUG_EN_PDF_LAYOUT_V1",
        "scope": "FORMATTING_ONLY",
        "pageCount": len(sheets),
        "bodyStart": body,
        "numberingPolicy": policy.model_dump(),
        "inferredNumbers": [
            {
                "page": page,
                "number": item.label,
                "method": item.method,
                "anchors": list(item.anchors),
            }
            for page, item in inferred.items()
        ],
        "issues": issues,
        "review": review,
        "indexChecks": indexes,
        "measurements": [
            {
                "page": s.number,
                "number": s.label,
                "a4": s.size_ok,
                **({"blank": s.blank_required} if s.number == 3 else {}),
                "captionLabelSizesPt": s.caption_sizes,
                "visibleMm": s.insets,
                "footerOffsetMm": s.center_offset_mm,
                "referenceLeftEdgeLines": s.reference_starts,
            }
            for s in sheets
        ],
        "notEvaluated": ["SEMANTIC_CONTENT", "CITATION_LINKING", "WORD_STYLE_SETTINGS"],
        "status": "REVIEW_REQUIRED",
    }


def inspect_formatting(
    data: bytes,
    *,
    expected_sha256: str,
    document_id: str,
    limits: PdfLimits | None = None,
    numbering: NumberingPolicy = IUG_EN,
) -> dict[str, object]:
    """Worker entry point. Use run_isolated with iug_en_formatting=True for uploads."""
    del document_id
    verify_source(data, expected_sha256)
    limits = limits or PdfLimits.default()
    if len(data) > limits.max_bytes:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "byte limit")
    sheets: list[Sheet] = []
    budget = limits.max_text_chars
    references = False
    with open_document(data) as pdf:
        if not 0 < len(pdf.pages) <= limits.max_pages:
            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "page limit")
        attrs = read_page_attributes(pdf)
        if sum(a.annotation_count for a in attrs) > MAX_LINK_ANNOTATIONS:
            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "annotation limit")
        features = read_features(pdf)
        numbers = {p.objgen: i for i, p in enumerate(pdf.pages, 1)}
        with closing(pdfium.PdfDocument(data)) as doc:
            if len(doc) != len(attrs):
                raise PdfAnalysisError(PdfFailure.DOCUMENT_INVALID, "page count disagreement")
            for i, attr in enumerate(attrs):
                sheet = Sheet(i + 1)
                previous = sheets[-1].index if sheets else None
                sheets.append(sheet)
                with closing(doc[i]) as page:
                    if attr.user_unit != 1 or page.get_rotation() or page.get_bbox()[:2] != (0, 0):
                        sheet.reviews.append("UNSUPPORTED_GEOMETRY")
                        references = False
                        continue
                    if sheet.number == 3:
                        sheet.blank_required = third_page_is_blank(page, limits)
                        if sheet.blank_required:
                            w, h = page.get_size()
                            sheet.size_ok = abs(w - 210 * PT) <= 0.5 and abs(h - 297 * PT) <= 0.5
                            continue
                    budget, references = _read_sheet(
                        page, sheet, limits, budget, previous, references
                    )
                if sheet.index:
                    sheet.targets = _group_targets(sheet, _links(pdf.pages[i], numbers))
    out = _report(sheets, numbering)
    out["sourceSha256"] = expected_sha256.lower()
    out["technicalInventory"] = {
        "attachments": features.attachment_count,
        "activeContent": features.active_content_present,
    }
    if len(json.dumps(out)) > limits.max_artifact_bytes:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "result limit")
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("pdf", type=Path)
    parser.add_argument("--arabic", action="store_true", help="use Arabic IUG layout measurements")
    parser.add_argument("--numbering-policy", type=Path, help="trusted scoped JSON policy")
    args = parser.parse_args()
    policy = None
    if args.numbering_policy:
        with args.numbering_policy.open("rb") as stream:
            raw = stream.read(4097)
        if len(raw) > 4096:
            parser.error("numbering policy exceeds 4096 bytes")
        policy = (ArabicNumberingPolicy if args.arabic else NumberingPolicy).model_validate_json(
            raw
        )
    limits = PdfLimits.default()
    with args.pdf.open("rb") as src:
        data = src.read(limits.max_bytes + 1)
    if len(data) > limits.max_bytes:
        raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "byte limit")
    digest = hashlib.sha256(data).hexdigest()
    result = run_isolated(
        data,
        expected_sha256=digest,
        document_id="layout",
        limits=limits,
        iug_en_formatting=not args.arabic,
        iug_ar_formatting=args.arabic,
        numbering=policy,
    )
    with args.pdf.open("rb") as src:
        if hashlib.file_digest(src, "sha256").hexdigest() != digest:
            raise PdfAnalysisError(PdfFailure.SOURCE_INTEGRITY_FAILED)
    print(json.dumps(result, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
