"""Template-style pagination, using only in-memory synthetic documents."""

import hashlib
import json

import pytest

from app.docx.analyzer import AnalysisRequest, analyze
from app.docx.layout_preflight import inspect_template
from app.engine.rules.outcomes import Outcome
from tests.docx.builder import DocxBuilder, W, section_properties
from tests.docx.test_thesis_layout import HEADING, RTL, ceiling, facts, fonts, p, values
from tests.pdf.builder import many_pages_pdf

BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
COVER = "<w:p><w:r><w:drawing><wp:anchor/></w:drawing></w:r></w:p>"
BLANK = '<w:p><w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:pPr></w:p>'
PAGE = (
    f'<w:fldSimple w:instr="PAGE"><w:r><w:rPr>{fonts()}</w:rPr><w:t>VIII</w:t></w:r></w:fldSimple>'
)


def template(*, cover=COVER, left=BREAK, right=BREAK, inner=BLANK):
    return (
        cover
        + p("Abstract")
        + p("English findings")
        + left
        + p("ملخص الرسالة", RTL + HEADING)
        + inner
        + p("كلمة " * 200, RTL)
        + right
        + p("Dedication", HEADING)
    )


def test_standalone_separators_render_with_no_synthetic_text():
    result = facts(template(cover=""))
    assert values(result, "referencePageCount") == ["3"]
    headings = {
        x["location"]["nodeId"]: x["value"]["number"]
        for x in result["facts"]
        if x["scope"].get("property") == "referenceStartPage"
        and x["scope"]["elementType"] == "HEADING"
    }
    assert headings == {"main/body/p:4": "2", "main/body/p:8": "3"}
    assert ceiling(result) == Outcome.PASS


@pytest.mark.parametrize(
    ("inner", "outcome"),
    [
        (BLANK, Outcome.PASS),
        (BLANK * 55, Outcome.FAIL),
        (p("تمهيد", RTL) + BREAK, Outcome.FAIL),
        ("<w:p/>", Outcome.INDETERMINATE),
        (COVER, Outcome.INDETERMINATE),
        (p("حرف", RTL, font="Absent"), Outcome.INDETERMINATE),
        ("<w:p><m:oMath/></w:p>", Outcome.INDETERMINATE),
    ],
)
def test_bounded_abstract_with_a_cover_drawing(inner, outcome):
    result = facts(template(inner=inner))
    assert not values(result, "referencePageCount")
    assert ceiling(result) == outcome
    assert not values(result, "referenceStartPage")
    assert all(
        "page" not in x.get("location", {})
        for x in result["facts"]
        if x["scope"].get("property") == "abstractPageCount"
    )


@pytest.mark.parametrize(
    "boundary",
    [
        "",
        "<w:p><w:r><w:lastRenderedPageBreak/></w:r></w:p>",
        '<w:p><w:r><w:br w:type="page"/><w:t>Other</w:t></w:r></w:p>',
        '<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:br w:type="page"/></w:r></w:p>',
    ],
)
def test_both_boundaries_are_required(boundary):
    assert ceiling(facts(template(left=boundary))) == Outcome.INDETERMINATE
    assert ceiling(facts(template(right=boundary))) == Outcome.INDETERMINATE


@pytest.mark.parametrize(
    ("footer", "margin", "expected"),
    [
        (PAGE, 1700, ["3"]),
        (PAGE, 800, []),
        ("<w:r><w:t>Other</w:t></w:r>", 1700, []),
        (PAGE.replace('instr="PAGE"', 'instr="DATE"'), 1700, []),
    ],
)
def test_reserved_footer_zone_is_not_evidence_of_printed_number(footer, margin, expected):
    section = section_properties(
        bottom=margin, extra='<w:footerReference w:type="default" r:id="rIdFooterdefault"/>'
    )
    data = DocxBuilder(
        body=template(cover="") + section,
        footers={"default": f'<w:ftr xmlns:w="{W}"><w:p>{footer}</w:p></w:ftr>'},
        footnotes=f'<w:footnotes xmlns:w="{W}"><w:footnote w:id="-1" w:type="separator"><w:p/></w:footnote></w:footnotes>',
    ).build()
    result = analyze(
        AnalysisRequest("fixture", data, hashlib.sha256(data).hexdigest(), retain_text=False)
    )
    fs = json.loads(result.artifact.content)["factSet"]
    assert values(fs, "referencePageCount") == expected
    assert not values(fs, "pageNumber")


def test_independent_pdf_cannot_rescue_missing_docx_font(tmp_path):
    source = tmp_path / "source.docx"
    preview = tmp_path / "separate.pdf"
    data = DocxBuilder(body=p("Confidential", font="Absent") + section_properties()).build()
    source.write_bytes(data)
    preview.write_bytes(many_pages_pdf(4))
    result = inspect_template(source, preview)
    assert result["reason"] == "LAYOUT_FONT_UNAVAILABLE"
    assert result["referencePageCount"] is None
    assert result["independentPdf"]["pages"] == 4
    assert result["independentPdf"]["docxEvidence"] is False
    assert result["fontInventory"]["missingFaceCount"] == 1
    assert "Confidential" not in json.dumps(result) and "Absent" not in json.dumps(result)
    assert inspect_template(source, names=True)["fontInventory"]["missingFaces"] == [
        {"family": "Absent", "weight": 400, "style": "normal"}
    ]
    assert source.read_bytes() == data


@pytest.mark.parametrize(("height", "pages"), [(600, ["2"]), (30, ["1"]), (900, []), (0, [])])
def test_single_inline_drawing_reserves_declared_height(height, pages):
    box = f'<w:p><w:r><w:drawing><wp:inline><wp:extent cx="1270000" cy="{height * 12700}"/></wp:inline></w:drawing></w:r></w:p>'
    result = facts(p("First") + box + p("Line " * 200))
    assert values(result, "referencePageCount") == pages


def test_a_picture_mixed_with_text_is_not_a_standalone_box():
    picture = '<w:drawing><wp:inline><wp:extent cx="1270000" cy="1270000"/></wp:inline></w:drawing>'
    mixed = f"<w:p><w:r><w:rPr>{fonts()}</w:rPr><w:t>Caption</w:t>{picture}</w:r></w:p>"
    assert not values(facts(mixed), "referencePageCount")
