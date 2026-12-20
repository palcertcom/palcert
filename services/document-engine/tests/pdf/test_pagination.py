"""Generated PDFs only. Never commit an applicant's document or its contents."""

import hashlib
import json

import pikepdf
import pytest
from pydantic import ValidationError

from app.pdf.formatting import inspect_formatting
from app.pdf.isolation import run_isolated
from app.pdf.pagination import (
    IUG_EN,
    NumberingPolicy,
    PageEvidence,
    expected_numbers,
    resolve_numbers,
)
from tests.pdf.builder import document, font, page, serialize, text


def policy(**changes):
    return NumberingPolicy.model_validate(
        {**IUG_EN.model_dump(), "organization": "alternate", **changes}
    )


def report(data, **kwargs):
    return inspect_formatting(
        data, document_id="hidden", expected_sha256=hashlib.sha256(data).hexdigest(), **kwargs
    )


def synthetic(printed="4", split_target=False):
    pdf = document()
    fonts = {"F1": font(pdf)}
    toc = (
        text("Table of Contents", x=140)
        + text("Chapter 1 .... 1", x=100, y=620)
        + text("Chapter 2 private fragment", x=100, y=600)
        + text("continued .... " + printed, x=100, y=580)
        + text("Ordinary .... 5", x=100, y=560)
        + text("I", x=303, y=45)
    )
    for content in (
        toc,
        text("Prior", x=150) + text("II", x=302, y=45),
        text("Chapter 1", x=230, y=450) + text("Introduction", x=220, y=400),
        text("Body", x=120) + text("2", x=301, y=45),
        text("Body", x=120) + text("3", x=301, y=45),
        text("Chapter 2", x=200, y=400),
        text("Body", x=120) + text("5", size=10, x=300, y=78),
    ):
        pdf.pages.append(page(pdf, content, fonts=fonts))
    pdf.pages[0].Annots = [
        pikepdf.Dictionary(
            Subtype=pikepdf.Name.Link,
            Rect=[99, y - 3, 365, y + 13],
            Dest=pikepdf.Array([pdf.pages[target - 1].obj, pikepdf.Name.Fit]),
        )
        for y, target in [(620, 3), (600, 5 if split_target else 6), (580, 6), (560, 7)]
    ]
    return serialize(pdf)


def test_hidden_start_wrapped_entry_and_raised_footer():
    data = synthetic()
    digest = hashlib.sha256(data).hexdigest()
    out = report(data)
    assert out["bodyStart"] == 3
    assert [(r["footer"], r["resolvedNumber"], r["numberSource"]) for r in out["indexChecks"]] == [
        (None, "1", "SECTION_START"),
        (None, "4", "BETWEEN_FOOTERS"),
        ("5", "5", "PRINTED"),
    ]
    assert all(r["status"] == "MATCH" for r in out["indexChecks"])
    assert out["indexChecks"][1]["anchors"] == [5, 7]
    assert out["measurements"][5]["number"] is None
    assert out["review"] == [
        {"code": "INDEX_UNOBSERVED", "index": "figures"},
        {"code": "INDEX_UNOBSERVED", "index": "tables"},
    ]
    assert {"code": "THIRD_PAGE_NOT_BLANK", "page": 3} in out["issues"]
    assert "private fragment" not in json.dumps(out)
    assert hashlib.sha256(data).hexdigest() == digest


def test_wrong_index_never_supplies_inferred_value():
    out = report(synthetic(printed="99"))
    assert out["inferredNumbers"] == report(synthetic())["inferredNumbers"]
    (issue,) = [r for r in out["issues"] if r["code"] == "INDEX_PAGE"]
    assert (issue["printed"], issue["resolvedNumber"], issue["targetPage"]) == ("99", "4", 6)


def test_disagreeing_fragments_do_not_shift_subsequent_links():
    out = report(synthetic(split_target=True))
    assert not out["indexChecks"]
    assert {"code": "INDEX_LINK_COVERAGE", "page": 1} in out["review"]


def test_worker_receives_only_selected_policy():
    data = synthetic()
    args = {"expected_sha256": hashlib.sha256(data).hexdigest(), "document_id": "private"}
    alt = policy(count_dividers=False)
    out = run_isolated(data, **args, iug_en_formatting=True, numbering=alt)
    assert out == report(data, numbering=alt)
    assert out["inferredNumbers"] == []
    assert out["indexChecks"][0]["numberStatus"] == "UNRESOLVED"
    assert report(data)["numberingPolicy"] == IUG_EN.model_dump()
    assert len(report(data)["inferredNumbers"]) == 2
    with pytest.raises(ValueError):
        run_isolated(data, **args, iug_ar_formatting=True, numbering=alt)


@pytest.mark.parametrize(
    "changes",
    [
        {"first_number": 0},
        {"max_gap": -1},
        {"max_gap": 9},
        {"count_dividers": "false"},
        {"organization": ""},
        {"version": ""},
        {"standard": ""},
        {"extra": "x"},
    ],
)
def test_bad_policies_are_rejected(changes):
    with pytest.raises(ValidationError):
        policy(**changes)


def evidence(*labels):
    return [PageEvidence(x) for x in labels]


@pytest.mark.parametrize(
    "labels",
    [
        ("1", "2", None),
        ("1", None, "4"),
        ("1", "2", None, "2"),
        ("1", "2", None, "IV"),
        ("1", None, None, "4"),
        ("1", None, "3", "3"),
        ("1", None, "3", "2"),
        ("1", None, "3", "1"),
        ("1", "II", None, "4"),
        ("1", "9", "3", None, "5"),
    ],
)
def test_no_extrapolation_restarts_duplicates_or_contradictions(labels):
    assert resolve_numbers(evidence(*labels), IUG_EN)[1] == {}


def test_unusable_page_breaks_evidence_but_later_pair_is_independent():
    pages = evidence("1", None, "3", "4", None, "6")
    pages[2] = PageEvidence("3", eligible=False)
    assert set(resolve_numbers(pages, IUG_EN)[1]) == {5}


def test_skipped_divider_does_not_increment_other_institution_sequence():
    pages = evidence("10", None, "11", None, "13")
    pages[1] = PageEvidence(None, divider=True)
    alt = policy(first_number=10, count_dividers=False)
    start, found = resolve_numbers(pages, alt)
    assert expected_numbers(pages, start, alt) == {1: 10, 3: 11, 4: 12, 5: 13}
    assert set(found) == {4}
    assert found[4].label == "12"
    assert resolve_numbers(pages, IUG_EN)[1] == {}


def test_bounded_run_uses_two_real_anchors():
    pages = evidence("1", None, None, "4")
    assert resolve_numbers(pages, policy(max_gap=0))[1] == {}
    found = resolve_numbers(pages, policy(max_gap=2))[1]
    assert [(x.label, x.anchors) for x in found.values()] == [("2", (1, 4)), ("3", (1, 4))]


def test_hidden_start_needs_roman_transition_and_two_following_anchors():
    pages = evidence("I", "II", None, "2", "3")
    assert resolve_numbers(pages, IUG_EN) == (None, {})
    pages[2] = PageEvidence(None, divider=True, introduction=True)
    assert resolve_numbers(pages, IUG_EN)[0] == 3
    assert resolve_numbers(pages, policy(start_after_roman=False)) == (None, {})
    assert resolve_numbers(pages[:-1], IUG_EN) == (None, {})
    pages[1] = PageEvidence("IV")
    assert resolve_numbers(pages, IUG_EN) == (None, {})


def test_seven_synthetic_separators_remain_unprinted():
    # Independent fixture with different positions from the private acceptance run.
    gaps = {1, 5, 10, 15, 19, 22, 26}
    pages = evidence("I", "II")
    for n in range(1, 29):
        pages.append(PageEvidence(None if n in gaps else str(n), n in gaps, n == 1))
    start, found = resolve_numbers(pages, IUG_EN)
    assert start == 3
    assert {p: val.label for p, val in found.items()} == {n + 2: str(n) for n in gaps}
    assert all(pages[p - 1].label is None for p in found)


@pytest.mark.parametrize("suffix, expected", [("2", "MATCH"), ("2022", "REVIEW")])
def test_space_only_leader_needs_independent_confirmation(suffix, expected):
    pdf = document()
    fonts = {"F1": font(pdf)}
    toc = text("List of Tables", x=100) + text("Table (1.2): Long heading " + suffix, x=100, y=600)
    caption = text("Table 3(1.2): Sample", x=130) + text("2", x=302, y=45)
    for content in (toc, caption):
        pdf.pages.append(page(pdf, content, fonts=fonts))
    pdf.pages[0].Annots = [
        pikepdf.Dictionary(
            Subtype=pikepdf.Name.Link,
            Rect=[95, 590, 450, 612],
            Dest=pikepdf.Array([pdf.pages[1].obj, pikepdf.Name.Fit]),
        )
    ]
    out = report(serialize(pdf))
    assert out["indexChecks"][0]["status"] == expected
    assert not any(issue["code"] == "INDEX_PAGE" for issue in out["issues"])
