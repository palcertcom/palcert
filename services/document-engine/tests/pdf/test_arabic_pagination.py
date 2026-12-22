"""Synthetic controls only. No institutional documents or external fonts."""

import hashlib
import json
from io import BytesIO

import pikepdf
import pytest
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen
from pydantic import ValidationError

from app.pdf.arabic_formatting import _section, inspect_arabic
from app.pdf.arabic_labels import Label, LabelReader, normalize
from app.pdf.arabic_pagination import Entry, entries, footer, pagination
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits
from app.pdf.pagination import IUG_AR, ArabicNumberingPolicy, PageEvidence, resolve_numbers
from tests.pdf.builder import document, font, page, serialize, text, text_matrix


def policy(**changes):
    return ArabicNumberingPolicy.model_validate(
        {**IUG_AR.model_dump(), "organization": "alternate", **changes}
    )


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        ("٢١", "21"),
        ("۳۲", "32"),
        ("12", "12"),
        (" ب ", "ب"),
        ("\u0660", None),
        ("0.", None),
        ("1٢", None),
        ("01", None),
        ("123456", None),
        ("12.3", None),
        ("private", None),
    ],
)
def test_only_short_unambiguous_labels(raw, expected):
    assert normalize(raw) == expected


def test_embedded_identity_map_beats_wrong_unicode_and_is_scoped():
    # A tiny generated TrueType cmap with a nonstandard GID for digit 2.
    builder = FontBuilder(1000, isTTF=True)
    names = [".notdef", "two"]
    builder.setupGlyphOrder(names)
    builder.setupCharacterMap({50: "two"})
    builder.setupGlyf({n: TTGlyphPen(None).glyph() for n in names})
    builder.setupHorizontalMetrics(dict.fromkeys(names, (600, 0)))
    builder.setupHorizontalHeader(ascent=800, descent=-200)
    builder.setupNameTable({"familyName": "Fixture", "styleName": "Regular"})
    builder.setupOS2()
    builder.setupPost()
    builder.setupMaxp()
    stream = BytesIO()
    builder.save(stream)
    pdf = document()
    child = pikepdf.Dictionary(
        Subtype=pikepdf.Name.CIDFontType2,
        CIDToGIDMap=pikepdf.Name.Identity,
        FontDescriptor=pikepdf.Dictionary(FontFile2=pdf.make_stream(stream.getvalue())),
    )
    face = pdf.make_indirect(
        pikepdf.Dictionary(
            Subtype=pikepdf.Name.Type0,
            Encoding=pikepdf.Name("/Identity-H"),
            DescendantFonts=pikepdf.Array([child]),
            ToUnicode=pdf.make_stream(b"1 beginbfchar <0001> <0030> endbfchar"),
        )
    )
    reader = LabelReader(PdfLimits())
    assert reader._decode(face, b"\x00\x01") == "2"
    assert reader._decode(face, b"\x00\x02") is None
    child.CIDToGIDMap = pdf.make_stream(b"\0\0")
    assert LabelReader(PdfLimits())._decode(face, b"\x00\x01") is None


def test_footer_isolated_from_notes_and_split_digits():
    labels = [Label(289, 55, "1"), Label(282, 55, "5"), Label(302, 74, "88")]
    assert footer(labels, 595, {"_labelInk": True}, "text").label == "51"
    assert footer(labels, 595, {"_labelInk": False}, "text").label is None
    assert not footer([], 595, {"_labelInk": True}, "text").eligible
    assert not footer([], 595, {"_labelInk": False}, "").eligible
    assert not footer([*labels, Label(300, 46, "5")], 595, {"_labelInk": True}, "text").eligible


@pytest.mark.parametrize(
    "changes",
    [
        {"front_letters": "أبب"},
        {"start_after_roman": True},
        {"front_letters": "abc"},
        {"max_gap": 9},
        {"count_dividers": "no"},
    ],
)
def test_invalid_policy_is_rejected(changes):
    with pytest.raises(ValidationError):
        policy(**changes)


def test_arabic_alphabet_boundary_needs_two_physical_anchors():
    divider = footer([], 595, {"_labelInk": False}, "األول الفصل\nنص")
    pages = [PageEvidence("س"), PageEvidence("ش"), divider, PageEvidence("2"), PageEvidence("3")]
    start, found = resolve_numbers(pages, IUG_AR)
    assert start == 3
    assert found[3].anchors == (1, 2, 4, 5)
    assert resolve_numbers(pages[:-1], IUG_AR) == (None, {})
    assert resolve_numbers(pages, policy(start_after_letters=False)) == (None, {})
    assert resolve_numbers(pages, policy(count_dividers=False)) == (None, {})
    assert resolve_numbers(pages, policy(front_letters="أبجد")) == (None, {})
    assert resolve_numbers([PageEvidence("ش"), *pages], IUG_AR) == (None, {})
    assert resolve_numbers([PageEvidence("I"), PageEvidence("II"), *pages[2:]], IUG_AR) == (
        None,
        {},
    )


def test_distinct_checks_for_alphabet_and_index():
    pages = [PageEvidence(c) for c in "أبج"]
    issues = []
    out = pagination(pages, [Entry(1, "contents", 1, "ج", 3)], IUG_AR, issues)
    assert out["indexChecks"][0]["status"] == "MATCH"
    assert issues == [{"code": "FRONT_LETTER_SEQUENCE", "page": 3, "previousPage": 2}]
    issues = []
    pagination(pages, [], policy(front_letters="أبجد"), issues)
    assert not issues


def test_wrapped_annotation_is_not_a_second_link():
    links = [(300, 280, 83, 5), (280, 260, 83, 5), (260, 240, 83, 5)]
    labels = [Label(85, 270, "3"), Label(85, 250, "3")]
    rows = entries(1, "tables", links, labels)
    assert [(r.row, r.printed) for r in rows] == [(2, "3"), (3, "3")]
    links[0] = (300, 280, 83, 4)
    assert entries(1, "tables", links, labels)[0].printed is None
    assert _section("التوضيحية والرسومات األشكال فهرس", "tables", True) == "figures"


def test_inferred_numbers_separate_from_observations_and_index():
    evidence = [PageEvidence("1"), PageEvidence(None, True), PageEvidence("3")]
    issues = []
    rows = [Entry(1, "contents", 1, "99", 2), Entry(1, "contents", 2, "2", None)]
    out = pagination(evidence, rows, IUG_AR, issues)
    wrong, missing = out["indexChecks"]
    assert (wrong["footer"], wrong["resolvedNumber"], wrong["status"]) == (None, "2", "MISMATCH")
    assert wrong["anchors"] == [1, 3]
    assert missing["status"] == "UNRESOLVED"
    assert len(issues) == 1
    assert pagination(evidence, rows, policy(max_gap=0), [])["unresolvedPages"] == [2]


def test_out_of_order_printed_numbers_never_fill_gaps():
    pages = [PageEvidence(n) for n in ("1", "2", "3", None, "5", None, "4", None, "6")]
    report = pagination(pages, [], IUG_AR, [])
    assert report["unresolvedPages"] == [4, 6, 8]
    assert report["sequenceConflicts"] == [7, 9]
    assert not report["inferredNumbers"]


def test_isolated_worker_with_independent_arabic_policy():
    pdf = document()
    ft = font(pdf)
    ft.Encoding = pikepdf.Name.WinAnsiEncoding
    for n in ["10", None, "12"]:
        content = text("private", x=120)
        if n:
            content += text_matrix(n, (1, 0, 0, 1, 285, 50))
        pdf.pages.append(page(pdf, content, fonts={"F1": ft}))
    data = serialize(pdf)
    args = {"document_id": "private", "expected_sha256": hashlib.sha256(data).hexdigest()}
    selected = policy(first_number=10)
    report = run_isolated(data, **args, iug_ar_formatting=True, numbering=selected)
    assert report == inspect_arabic(data, **args, numbering=selected)
    assert report["inferredNumbers"] == [
        {
            "page": 2,
            "number": "11",
            "method": "BETWEEN_FOOTERS",
            "anchors": [1, 3],
        }
    ]
    assert not inspect_arabic(data, **args)["inferredNumbers"]
    assert "private" not in json.dumps(report)
    assert hashlib.sha256(data).hexdigest() == args["expected_sha256"]
    with pytest.raises(ValueError):
        run_isolated(data, **args, iug_en_formatting=True, numbering=selected)


def test_numbering_status_is_independent_of_document_verdict():
    pages = [PageEvidence("1"), PageEvidence(None, True), PageEvidence("3")]
    links = [Entry(1, "contents", 1, "2", 2)]
    assert pagination(pages, links, IUG_AR, [])["numberingStatus"] == "MATCH"
    assert pagination(pages, links, policy(max_gap=0), [])["numberingStatus"] == "UNRESOLVED"
    assert pagination(pages, [], IUG_AR, [])["numberingStatus"] == "UNRESOLVED"
    wrong = [Entry(1, "contents", 1, "4", 2)]
    assert pagination(pages, wrong, IUG_AR, [])["numberingStatus"] == "MISMATCH"


def test_unprinted_dividers_do_not_hide_a_printed_reversal():
    def heading(body, number=None):
        labels = [Label(290, 50, number)] if number else []
        return footer(labels, 595, {"_labelInk": bool(labels)}, body)

    pages = [
        *[PageEvidence(None, eligible=False)] * 12,
        heading("الفصل الأول"),
        PageEvidence("1"),
        PageEvidence("2"),
        PageEvidence("3"),
        heading("والمراجع المصادر"),
        PageEvidence("5"),
        heading("العامة الفهارس\nنص"),
        heading("العامة الفهارس", "4"),
        heading("المالحق"),
        heading("المالحق", "6"),
    ]
    issues = []
    rows = [Entry(10, "contents", 1, "6", 22)]
    report = pagination(pages, rows, IUG_AR, issues)
    assert report["bodyStart"] == 14
    assert report["indexChecks"][0]["status"] == "MATCH"
    assert report["unresolvedPages"] == report["unresolvedDividerPages"] == [17, 19, 21]
    assert report["sequenceConflicts"] == [20, 22]
    assert not report["inferredNumbers"]
    assert report["numberingStatus"] == "MISMATCH"
    assert issues == [
        {
            "code": "BODY_NUMBER_REGRESSION",
            "previousPage": 18,
            "previousNumber": "5",
            "page": 20,
            "number": "4",
        }
    ]
    excluded = pagination(pages, rows, policy(count_dividers=False), [])
    assert excluded["unresolvedPages"] == []
    assert excluded["sequenceConflicts"] == [18, 20]
    assert excluded["numberingStatus"] == "MISMATCH"


@pytest.mark.parametrize("heading", ["الفهارس العامة", "العامة الفهارس"])
def test_general_indexes_do_not_inherit_references(heading):
    assert _section(heading, "references", False) == "general_indexes"
    assert _section("نص " + heading + " في الكتاب", "references", False) == "references"


def test_unreadable_footer_is_not_an_unprinted_divider_or_proof_of_reversal():
    unknown = footer([], 595, {"_labelInk": True}, "الملاحق")
    pages = [PageEvidence("1"), PageEvidence("4"), unknown, PageEvidence("3")]
    issues = []
    report = pagination(pages, [], IUG_AR, issues)
    assert report["unresolvedPages"] == [3]
    assert report["unresolvedDividerPages"] == []
    assert report["numberingStatus"] == "UNRESOLVED"
    assert not issues


def test_excluded_divider_keeps_numbered_short_page_in_sequence():
    blank = footer([], 595, {"_labelInk": False}, "الملاحق")
    printed = footer([Label(290, 50, "2")], 595, {"_labelInk": True}, "الملاحق")
    pages = [PageEvidence("1"), blank, printed]
    rows = [Entry(1, "contents", 1, "2", 3)]
    report = pagination(pages, rows, policy(count_dividers=False), [])
    assert report["numberingStatus"] == "MATCH"
    assert not report["unresolvedPages"] and not report["inferredNumbers"]
