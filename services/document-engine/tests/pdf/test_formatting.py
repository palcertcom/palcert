"""Synthetic IUG layout tests. No Word files, external fonts or production data."""

import hashlib
import json

import pikepdf
import pytest

from app.pdf import analyzer
from app.pdf.errors import PdfAnalysisError, PdfFailure
from app.pdf.formatting import inspect_formatting
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits
from tests.pdf.builder import (
    attachment_pdf,
    document,
    font,
    metadata_pdf,
    page,
    serialize,
    simple_text_pdf,
    text,
    user_unit_pdf,
)


def inspect(data, **kwargs):
    return inspect_formatting(
        data,
        expected_sha256=hashlib.sha256(data).hexdigest(),
        document_id="not-in-output",
        **kwargs,
    )


def book(printed="1", footer="1", link=True, caption="1.2", size=12, extra=b"", x=302):
    pdf = document()
    fonts = {"F1": font(pdf)}
    pdf.pages.append(
        page(
            pdf,
            text("List of Figures", x=110)
            + text("Figure (1.2) Demo .... " + printed, x=120, y=620)
            + text("I", x=303, y=55),
            fonts=fonts,
        )
    )
    pdf.pages.append(
        page(
            pdf,
            text("Figure (" + caption + "): Sample", x=100, size=size)
            + text(footer, x=x, y=55)
            + extra,
            fonts=fonts,
        )
    )
    pdf.pages.append(page(pdf, b""))
    if link:
        pdf.pages[0].Annots = [
            pikepdf.Dictionary(
                Subtype=pikepdf.Name.Link,
                Rect=[118, 615, 355, 635],
                Dest=pikepdf.Array([pdf.pages[1].obj, pikepdf.Name.Fit]),
            )
        ]
    return serialize(pdf)


def test_matching_index_and_caption_style():
    report = inspect(book())
    assert report["indexChecks"][0]["status"] == "MATCH"
    assert report["measurements"][1]["captionLabelSizesPt"] == {"Figure 1.2": 12}
    assert report["issues"] == []


def test_wrong_number_needs_both_destination_and_caption():
    report = inspect(book(printed="7"))
    (issue,) = report["issues"]
    assert (issue["code"], issue["printed"], issue["footer"], issue["targetPage"]) == (
        "INDEX_PAGE",
        "7",
        "1",
        2,
    )


@pytest.mark.parametrize(
    "kwargs",
    [
        {"caption": "3.2"},
        {"link": False},
        {"footer": "I"},
        {"footer": "missing"},
        {"extra": text("Figure (1.2): Duplicate", x=110, y=510)},
    ],
)
def test_ambiguous_index_is_review_only(kwargs):
    out = inspect(book(printed="7", **kwargs))
    assert not out["issues"]
    assert any(
        item["code"].startswith("INDEX_") and item.get("page") == 1 for item in out["review"]
    )


def test_non_body_font_is_not_a_body_size_violation():
    out = inspect(book(extra=text("a", size=7, x=200, y=350)))
    assert not out["issues"]
    assert [x["code"] for x in inspect(book(size=10))["issues"]] == ["CAPTION_FONT_SIZE"]


def test_visible_margins_ignore_spaces_but_detect_a_real_overrun():
    assert not inspect(book(extra=text("A                    ", x=498, y=510)))["issues"]
    assert not inspect(book(extra=b"1 g 520 450 60 20 re f\n"))["issues"]
    out = inspect(book(extra=b"0 g 510 450 24 20 re f\n"))
    (issue,) = out["issues"]
    assert issue["code"] == "VISIBLE_INSET" and issue["side"] == "right"
    assert issue["measuredMm"] == pytest.approx(21.52, abs=0.2)


def test_footer_offset_and_footer_only_are_separate():
    (issue,) = inspect(book(x=321))["issues"]
    assert issue["code"] == "FOOTER_OFFSET"
    assert issue["locations"][0]["page"] == 2
    out = inspect(simple_text_pdf(lines=()))
    assert "EMPTY_OR_LOW_CONTRAST" in {x["code"] for x in out["review"]}
    pdf = document()
    pdf.pages.append(page(pdf, text("1", x=302, y=55), fonts={"F1": font(pdf)}))
    out = inspect(serialize(pdf))
    assert {"code": "FOOTER_ONLY", "page": 1} in out["review"]
    assert out["issues"] == [{"code": "THIRD_PAGE_MISSING", "page": 3}]


def test_inventory_and_metadata_do_not_become_formatting_findings(monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail("semantic or metadata analysis ran")

    monkeypatch.setattr(analyzer, "discover", forbidden)
    monkeypatch.setattr(analyzer, "read_metadata", forbidden)
    for data in (
        attachment_pdf(name="private-example.xml"),
        metadata_pdf(
            xmp={"xmp:CreateDate": "2020-04-01T15:00:00+03:00"},
            doc_info={"/CreationDate": "D:20200401150000+03'00'"},
        ),
        simple_text_pdf(lines=("Hidden author (2018)", "Unrelated title")),
    ):
        result = inspect(data)
        assert result["scope"] == "FORMATTING_ONLY"
        assert result["issues"] == [{"code": "THIRD_PAGE_MISSING", "page": 3}]
        assert "citationAnalysis" not in result
        assert all(
            s not in json.dumps(result)
            for s in (
                "private-example",
                "2020-04",
                "Hidden author",
                "not-in-output",
                "Unrelated title",
            )
        )
    assert inspect(attachment_pdf())["technicalInventory"]["attachments"] == 1


def test_layout_walk_passes_six_thousand_lines_without_parsing_entries():
    pdf = document()
    fonts = {"F1": font(pdf)}
    content = b"".join(text("A", x=101, y=748 - i * 10, size=8) for i in range(64))
    for _ in range(95):
        pdf.pages.append(page(pdf, content, fonts=fonts))
    pdf.pages.append(
        page(
            pdf,
            text("References", x=250)
            + text("Sample", x=99, y=635)
            + text("Continuation", x=135, y=615)
            + text("Sample", x=99, y=590),
            fonts=fonts,
        )
    )
    out = inspect(serialize(pdf))
    assert out["measurements"][-1]["referenceLeftEdgeLines"] == 2
    assert out["measurements"][-2]["referenceLeftEdgeLines"] is None


@pytest.mark.parametrize(
    "budget",
    [
        {"max_bytes": 1},
        {"max_pages": 1},
        {"max_text_chars": 2},
        {"max_render_pixels": 100},
        {"max_artifact_bytes": 20},
    ],
)
def test_enforced_limits(budget):
    with pytest.raises(PdfAnalysisError) as err:
        inspect(book(), limits=PdfLimits(**budget))
    assert err.value.code == PdfFailure.LIMIT_EXCEEDED


def test_geometry_review_and_wrong_size_are_distinct():
    assert inspect(user_unit_pdf())["measurements"][0]["a4"] is None
    assert inspect(simple_text_pdf(media_box=(0, 0, 612, 792)))["issues"][0]["code"] == "NOT_A4"


def test_source_digest_before_parse_and_worker_reproducibility():
    with pytest.raises(PdfAnalysisError) as error:
        inspect_formatting(b"bad", expected_sha256="0" * 64, document_id="x")
    assert error.value.code == PdfFailure.SOURCE_INTEGRITY_FAILED
    data = book(printed="9")
    digest = hashlib.sha256(data).hexdigest()
    assert run_isolated(
        data, expected_sha256=digest, document_id="test", iug_en_formatting=True
    ) == inspect(data)
    assert hashlib.sha256(data).hexdigest() == digest


def test_colon_in_index_is_not_a_second_caption():
    pdf = document()
    fonts = {"F1": font(pdf)}
    pdf.pages.append(
        page(
            pdf,
            text("List of Tables", x=110)
            + text("Table (1.3): Demo .... 3", x=110, y=600, size=9)
            + text("ii", x=302, y=55),
            fonts=fonts,
        )
    )
    report = inspect(serialize(pdf))
    first = report["measurements"][0]
    assert first["captionLabelSizesPt"] == {}
    assert first["number"] == "ii"
