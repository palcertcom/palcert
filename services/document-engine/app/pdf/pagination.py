"""Scoped, read-only logical page numbers. Index text is never an input."""

from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from typing import Annotated

from pydantic import BaseModel, ConfigDict, Field, model_validator

Scope = Annotated[str, Field(pattern=r"^[A-Za-z0-9_.-]{1,100}$")]


class NumberingPolicy(BaseModel):
    """One trusted standard version selected by the caller for this inspection."""

    model_config = ConfigDict(extra="forbid", strict=True, frozen=True)
    organization: Scope
    standard: Scope
    version: Scope
    first_number: int = Field(ge=1, le=9999)
    count_dividers: bool
    start_after_roman: bool
    max_gap: int = Field(ge=0, le=8)


class ArabicNumberingPolicy(NumberingPolicy):
    start_after_roman: bool = False
    start_after_letters: bool
    front_letters: str = Field(pattern=r"^[ء-غف-ي]{2,40}$")

    @model_validator(mode="after")
    def check_sequence(self) -> ArabicNumberingPolicy:
        if self.start_after_roman or len(set(self.front_letters)) != len(self.front_letters):
            raise ValueError("expected a unique Arabic front-matter sequence")
        return self


IUG_AR = ArabicNumberingPolicy(
    organization="IUG",
    standard="AR_THESIS",
    version="1",
    first_number=1,
    count_dividers=True,
    start_after_letters=True,
    front_letters="أبتثجحخدذرزسشصضطظعغفقكلمنهوي",
    max_gap=1,
)


IUG_EN = NumberingPolicy(
    organization="IUG",
    standard="EN_THESIS",
    version="1",
    first_number=1,
    count_dividers=True,
    start_after_roman=True,
    max_gap=1,
)


@dataclass(frozen=True)
class PageEvidence:
    label: str | None
    divider: bool = False
    introduction: bool = False
    eligible: bool = True


@dataclass(frozen=True)
class Inference:
    label: str
    method: str
    anchors: tuple[int, ...]  # physical pages, one-based


def _roman(n: int) -> str:
    result = ""
    for value, symbol in (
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
        count, n = divmod(n, value)
        result += symbol * count
    return result


def _roman_boundary(pages: list[PageEvidence], i: int) -> bool:
    if i < 2:
        return False
    a, b = pages[i - 2 : i]
    if not (a.eligible and b.eligible and a.label and b.label):
        return False
    pair = a.label.upper(), b.label.upper()
    return any(pair == (_roman(n), _roman(n + 1)) for n in range(1, len(pages)))


def expected_numbers(
    pages: list[PageEvidence], start: int | None, policy: NumberingPolicy
) -> dict[int, int]:
    """One-based physical pages mapped to the configured logical sequence."""
    if start is None:
        return {}
    result = {}
    number = policy.first_number
    for physical, page in enumerate(pages[start - 1 :], start):
        if page.divider and not policy.count_dividers:
            continue
        result[physical] = number
        number += 1
    return result


def resolve_numbers(
    pages: list[PageEvidence], policy: NumberingPolicy
) -> tuple[int | None, dict[int, Inference]]:
    """Require independent, unique printed anchors. Never chain inferred numbers."""
    first = policy.first_number
    counts = Counter(p.label for p in pages if p.label)
    starts = [i for i, p in enumerate(pages) if p.label == str(first) and p.eligible]
    inferred: dict[int, Inference] = {}

    def anchor(index: int, number: int) -> bool:
        if not 0 <= index < len(pages) or counts[str(number)] != 1:
            return False
        page = pages[index]
        return page.eligible and page.label == str(number)

    def boundary(i: int) -> bool:
        if isinstance(policy, ArabicNumberingPolicy):
            if not policy.start_after_letters or i < 2:
                return False
            left, right = pages[i - 2 : i]
            return bool(
                left.eligible
                and right.eligible
                and left.label
                and right.label
                and len(left.label) == len(right.label) == 1
                and counts[left.label] == counts[right.label] == 1
                and left.label + right.label in policy.front_letters
            )
        return policy.start_after_roman and _roman_boundary(pages, i)

    if counts[str(first)] == 0 and policy.max_gap:
        for i, page in enumerate(pages):
            if (
                page.eligible
                and page.divider
                and page.introduction
                and not page.label
                and policy.count_dividers
                and anchor(i + 1, first + 1)
                and anchor(i + 2, first + 2)
                and boundary(i)
            ):
                starts.append(i)
    if len(starts) != 1 or counts[str(first)] > 1:
        return None, {}
    start = starts[0]
    if pages[start].divider and not policy.count_dividers:
        return None, {}
    if not pages[start].label:
        inferred[start + 1] = Inference(
            str(first), "SECTION_START", (start - 1, start, start + 2, start + 3)
        )

    # A contradictory printed value stops the sequence. Unsupported sheets
    # interrupt evidence: resume only from a fresh, independently aligned label.
    expected = expected_numbers(pages, start + 1, policy)
    last: int | None = None
    for physical in range(start + 1, len(pages) + 1):
        page = pages[physical - 1]
        if physical not in expected:
            if page.label:
                break
            last = None
            continue
        if page.label is not None and page.label != str(expected[physical]):
            break
        if not page.eligible:
            last = None
            continue
        if page.label is None:
            continue
        if not anchor(physical - 1, expected[physical]):
            break
        if last is not None and 0 < physical - last - 1 <= policy.max_gap:
            gap = range(last + 1, physical)
            if all(not counts[str(expected[j])] for j in gap):
                for j in gap:
                    inferred[j] = Inference(str(expected[j]), "BETWEEN_FOOTERS", (last, physical))
        last = physical
    return start + 1, inferred
