"""Synthetic Arabic layout controls. No external documents or fonts."""

import hashlib
import json

import pytest

from app.pdf import arabic_formatting as ar
from app.pdf.errors import PdfAnalysisError, PdfFailure
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits
from tests.pdf.builder import document, font, page, serialize, text


def sample(extra=b"", footer="2", x=287, size=14):
    pdf = document()
    fonts = {"F1": font(pdf)}
    pdf.pages.append(
        page(
            pdf,
            text("Private sample", x=100, size=size) + extra + text(footer, x=x, y=55),
            fonts=fonts,
        )
    )
    pdf.pages.append(page(pdf, b""))
    pdf.pages.append(page(pdf, b""))
    return serialize(pdf)


def args(data):
    return {"expected_sha256": hashlib.sha256(data).hexdigest(), "document_id": "private-id"}


def read(data):
    return ar.inspect_arabic(data, **args(data))


@pytest.mark.parametrize(
    ("heading", "previous", "links", "expected"),
    [
        ("فهرس المحتويات", "unclassified", True, "contents"),
        ("الجداول فهرس", "contents", True, "tables"),
        ("", "tables", True, "tables"),
        ("", "tables", False, "unclassified"),
        ("الأول الفصل", "tables", False, "body"),
        ("المصادر والمراجع", "body", False, "references"),
        ("الملاحق قائمة", "references", False, "appendix"),
    ],
)
def test_sections(heading, previous, links, expected):
    assert ar._section(heading, previous, links) == expected


def test_arabic_worker_is_private_and_opt_in():
    data = sample()
    out = run_isolated(data, **args(data), iug_ar_formatting=True)
    assert out == read(data)
    assert out["profile"] == "IUG_AR_PDF_LAYOUT_V1"
    assert out["status"] == "REVIEW_REQUIRED"
    assert "private" not in json.dumps(out).lower()
    assert abs(out["measurements"][0]["footerOffsetMm"]) < 0.5
    with pytest.raises(ValueError):
        run_isolated(data, **args(data), iug_ar_formatting=True, iug_en_formatting=True)


def test_guards():
    data = sample()
    with pytest.raises(PdfAnalysisError) as err:
        ar.inspect_arabic(data, document_id="abc", expected_sha256="0" * 64)
    assert err.value.code == PdfFailure.SOURCE_INTEGRITY_FAILED
    with pytest.raises(PdfAnalysisError) as err:
        ar.inspect_arabic(data, **args(data), limits=PdfLimits(max_render_pixels=1000))
    assert err.value.code == PdfFailure.LIMIT_EXCEEDED


@pytest.mark.parametrize(
    ("extra", "sides"),
    [
        (b"0 g 86 400 408 10 re f\n", []),
        (b"0 g 86 400 417 10 re f\n", ["right"]),
        (b"0 g 74 400 417 10 re f\n", ["left"]),
        (b"0 g 68 400 442 10 re f\n", ["left", "right"]),
        (b"1 g 68 400 442 10 re f\n", []),
    ],
)
def test_arabic_visible_insets(monkeypatch, extra, sides):
    data = sample(extra)
    assert read(data)["issues"] == []
    monkeypatch.setattr(ar, "_section", lambda *_: "body")
    assert read(data)["issues"] == (
        [{"code": "VISIBLE_INSET", "page": 1, "sides": sides}] if sides else []
    )


@pytest.mark.parametrize(("size", "small"), [(10, True), (11, False), (14, False)])
def test_small_type_needs_context(monkeypatch, size, small):
    monkeypatch.setattr(ar, "_section", lambda *_: "body")
    out = read(sample(size=size))
    assert not out["issues"]
    item = out["measurements"][0]
    assert ("CHECK_SMALL_TYPE_CONTEXT" in item["review"]) == small


def test_broken_mapping_never_becomes_a_page_number():
    item = read(sample(footer="0."))["measurements"][0]
    assert item["footerKind"] == "numericCandidate"
    assert "number" not in item and item["visibleMm"]["bottom"] > 30
    assert read(sample(footer=""))["measurements"][0]["footerKind"] == "absent"
    assert "FOOTER_ALIGNMENT" in read(sample(x=318))["measurements"][0]["review"]


def test_multiline_table_markers_are_not_link_counts():
    assert len(ar.CAPTION.findall("جدول (1-1)\n.....\n(2-1 )جدول")) == 2


def test_numeric_transition_requires_an_index_and_prior_lettering():
    assert ar._after_index("tables", False, "numericCandidate", True)
    assert not ar._after_index("tables", True, "numericCandidate", True)
    assert not ar._after_index("tables", False, "letter", True)
    assert not ar._after_index("tables", False, "numericCandidate", False)
    assert not ar._after_index("appendix", False, "numericCandidate", True)
