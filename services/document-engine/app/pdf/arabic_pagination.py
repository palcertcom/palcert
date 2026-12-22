"""Logical numbers and internal destinations for Arabic Word-exported PDFs."""

from __future__ import annotations

import itertools
from collections import Counter
from dataclasses import dataclass
from typing import Any

from app.pdf.arabic_labels import Label, normalize
from app.pdf.pagination import (
    ArabicNumberingPolicy,
    PageEvidence,
    expected_numbers,
    resolve_numbers,
)


@dataclass(frozen=True)
class Entry:
    page: int
    index: str
    row: int
    printed: str | None
    target: int | None


def _one(labels: list[Label]) -> str | None:
    if len(labels) == 1:
        return labels[0].value
    if not 2 <= len(labels) <= 5:
        return None
    ordered = sorted(labels, key=lambda s: s.x)
    if not all(len(v.value) == 1 and v.value.isdecimal() for v in ordered):
        return None
    if any(abs(v.y - ordered[0].y) > 0.5 for v in ordered):
        return None
    if any(not 3 <= b.x - a.x <= 12 for a, b in itertools.pairwise(ordered)):
        return None
    return normalize("".join(v.value for v in ordered))


def footer(labels: list[Label], width: float, item: dict[str, Any], body: str) -> PageEvidence:
    # Ignore footnotes sharing the bottom 75 pt. A separately rendered band
    # establishes whether the central footer has ink at all.
    candidates = [v for v in labels if abs(v.x - width / 2) < 55 and 0 < v.y < 68]
    value = _one(candidates)
    ink = item.pop("_labelInk", None)
    lines = body.splitlines()
    words = (
        set(lines[0].replace("ـ", "").replace("األ", "الأ").strip(" :").split()) if lines else set()
    )
    chapter = "الفصل" in words
    divider = bool(
        1 <= len(lines) <= 4
        and (
            chapter
            or words.intersection(
                {
                    "المراجع",
                    "والمراجع",
                    "الملاحق",
                    "المالحق",
                    "الفهارس",
                }
            )
        )
    )
    intro = divider and chapter and "الأول" in words
    if ink is None or (not lines and not value):
        return PageEvidence(None, eligible=False)
    if not ink:
        return PageEvidence(None, divider, intro, eligible=not candidates)
    if value is None:
        return PageEvidence(None, eligible=False)
    # A short numbered section can repeat the title of its unnumbered divider.
    return PageEvidence(value)


def entries(
    page: int, index: str, links: list[tuple[float, float, float, int | None]], labels: list[Label]
) -> list[Entry]:
    """Pair by y and left edge, never by using the destination's number."""
    result: list[Entry] = []
    if len(links) > 256 or len(labels) > 1024:
        return result
    for i, (top, bottom, left, target) in enumerate(links):
        if not 0 < top - bottom <= 72 or left < 0:
            result.append(Entry(page, index, i + 1, None, target))
            continue
        nearby = [v for v in labels if bottom <= v.y < top and left - 14 <= v.x <= left + 11]
        printed = _one(nearby)
        if not nearby and target and i + 1 < len(links):
            # A wrapped line has its own adjacent annotation with the same
            # destination. A row with a number is never collapsed.
            next_top, next_bottom, next_left, next_target = links[i + 1]
            if (
                next_target == target
                and abs(next_top - bottom) <= 2
                and any(
                    next_bottom <= v.y < next_top and next_left - 14 <= v.x <= next_left + 11
                    for v in labels
                )
            ):
                continue
        result.append(Entry(page, index, i + 1, printed, target))
    return result


def pagination(
    pages: list[PageEvidence],
    rows: list[Entry],
    policy: ArabicNumberingPolicy,
    issues: list[dict[str, Any]],
) -> dict[str, Any]:
    start, inferred = resolve_numbers(pages, policy)
    counts = Counter(p.label for p in pages if p.label)
    checks = []
    for row in rows:
        actual = pages[row.target - 1] if row.target and 1 <= row.target <= len(pages) else None
        observed = actual.label if actual else None
        estimate = inferred.get(row.target) if row.target else None
        number = observed if observed and counts[observed] == 1 else None
        if estimate:
            number = estimate.label
        status = "UNRESOLVED"
        if number and row.printed:
            status = "MATCH" if number == row.printed else "MISMATCH"
        check = {
            "page": row.page,
            "row": row.row,
            "index": row.index,
            "targetPage": row.target,
            "footer": observed,
            "printed": row.printed,
            "resolvedNumber": number,
            "numberSource": estimate.method if estimate else ("PRINTED" if number else None),
            "anchors": list(estimate.anchors) if estimate else [],
            "numberStatus": status,
            "status": status,
        }
        checks.append(check)
        if status == "MISMATCH":
            issues.append({"code": "INDEX_PAGE", **check})
    # Compare observed front matter to the selected alphabet independently
    # from whether each link reproduces the number actually printed.
    letters = [
        (i, p.label)
        for i, p in enumerate(pages, 1)
        if p.label and not p.label.isdecimal() and (not start or i < start)
    ]
    for (previous, a), (i, b) in itertools.pairwise(letters):
        if i == previous + 1 and a + b not in policy.front_letters:
            issues.append({"code": "FRONT_LETTER_SEQUENCE", "page": i, "previousPage": previous})
    expected = expected_numbers(pages, start, policy)
    gaps = [i for i in expected if not pages[i - 1].label and i not in inferred]
    divider_gaps = [i for i in gaps if pages[i - 1].eligible and pages[i - 1].divider]
    # A backwards step is measurable even when the intervening divider
    # has no reliable logical number. Do not bridge unreadable pages.
    prior: tuple[int, str] | None = None
    if start is not None:
        for i, page in enumerate(pages[start - 1 :], start):
            if page.eligible and page.divider and page.label is None:
                continue
            if not page.eligible or not page.label or not page.label.isdecimal():
                prior = None
                continue
            if prior and int(page.label) < int(prior[1]):
                issues.append(
                    {
                        "code": "BODY_NUMBER_REGRESSION",
                        "previousPage": prior[0],
                        "previousNumber": prior[1],
                        "page": i,
                        "number": page.label,
                    }
                )
            prior = i, page.label
    conflicts = [
        i
        for i, number in expected.items()
        if pages[i - 1].label and pages[i - 1].label != str(number)
    ]
    unresolved = (
        not start
        or gaps
        or conflicts
        or not checks
        or any(check["status"] == "UNRESOLVED" for check in checks)
    )
    status = "UNRESOLVED" if unresolved else "MATCH"
    mismatches = {"INDEX_PAGE", "FRONT_LETTER_SEQUENCE", "BODY_NUMBER_REGRESSION"}
    if any(issue["code"] in mismatches for issue in issues):
        status = "MISMATCH"
    return {
        "numberingStatus": status,
        "unresolvedPages": gaps,
        "unresolvedDividerPages": divider_gaps,
        "sequenceConflicts": conflicts,
        "numberingPolicy": policy.model_dump(),
        "bodyStart": start,
        "indexChecks": checks,
        "inferredNumbers": [
            {"page": i, "number": v.label, "method": v.method, "anchors": list(v.anchors)}
            for i, v in inferred.items()
        ],
    }
