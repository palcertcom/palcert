"""No private template, font binaries or native office programs are needed."""

import hashlib
import json

import pytest

from app.docx.analyzer import AnalysisRequest, analyze
from app.docx.layout_preflight import font_pack_digest, inspect_template
from tests.docx.builder import DocxBuilder, run, section_properties, style, styles_part
from tests.docx.test_thesis_layout import facts, fonts, p, values

LOOK = '<w:tblLook w:firstRow="1" w:firstColumn="1" w:lastRow="0" w:lastColumn="0"/>'
STYLE = '<w:tblStyle w:val="Shading"/>'
ROW = '<w:tblStylePr w:type="firstRow"><w:pPr><w:spacing w:after="0"/></w:pPr><w:rPr><w:b/></w:rPr></w:tblStylePr>'
COL = '<w:tblStylePr w:type="firstCol"><w:rPr><w:b/></w:rPr></w:tblStylePr>'


def cell(width, span=1, body=None, unit="pct", extra=""):
    return (
        f'<w:tc><w:tcPr><w:tcW w:w="{width}" w:type="{unit}"/>'
        f'<w:gridSpan w:val="{span}"/>{extra}</w:tcPr>' + (body or p("Cell")) + "</w:tc>"
    )


def table(props="", merged=None, lower=None):
    return (
        '<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/>' + props + "</w:tblPr>"
        '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6000"/></w:tblGrid>'
        "<w:tr>"
        + (merged or cell(5000, 2))
        + "</w:tr><w:tr>"
        + (lower or cell(1667) + cell(3333))
        + "</w:tr></w:tbl>"
    )


def check_styled(look=LOOK, extra=ROW + COL):
    data = DocxBuilder(
        body=table(STYLE + look) + section_properties(),
        styles=styles_part(style("Shading", style_type="table", name="Shading", extra=extra)),
    ).build()
    result = analyze(
        AnalysisRequest("test", data, hashlib.sha256(data).hexdigest(), retain_text=False)
    )
    return json.loads(result.artifact.content)


def test_conditional_emphasis_and_percentage_widths():
    doc = check_styled()
    fs = doc["factSet"]
    assert values(fs, "referencePageCount") == ["1"]
    assert not values(fs, "tableWidth")
    assert "TABLE_STYLE_CONDITIONAL_IGNORED" not in str(doc["warnings"])
    assert len(values(fs, "referenceStartPage")) == 3
    assert values(fs, "bold").count(True) == 2


@pytest.mark.parametrize(
    ("look", "extra"),
    [
        ("", ROW),
        (LOOK, ROW.replace("firstRow", "band1Horz")),
        (LOOK, ROW.replace("<w:b/>", '<w:sz w:val="18"/>')),
        (LOOK, ROW + ROW),
    ],
)
def test_uncertain_condition_never_certifies_table(look, extra):
    doc = check_styled(look, extra)
    assert not values(doc["factSet"], "referencePageCount")
    assert "TABLE_STYLE_CONDITIONAL_IGNORED" in str(doc["warnings"])


@pytest.mark.parametrize("props", ["", "<w:bidiVisual/>"])
def test_merged_grid_rounding_and_order(props):
    result = facts(table(props, lower=cell(1667) + cell(3334)))
    assert values(result, "referencePageCount") == ["1"]
    assert values(result, "columnCount") == ["2"]
    assert len(values(result, "referenceStartPage")) == 3


@pytest.mark.parametrize(
    "xml",
    [
        table(lower=cell(1667) + cell(3300)),
        table(merged=cell(5000, 3)),
        table(merged=cell(5000, 2, extra='<w:vMerge w:val="restart"/>')),
        table(lower=cell(1667) + cell(3333, unit="dxa")),
        table("<w:tblpPr/>"),
        table(merged=cell(4500, 2)),
        table(lower=cell(20) + cell(4980)),
    ],
)
def test_unsupported_grid_does_not_emit_pages(xml):
    assert not values(facts(xml), "referencePageCount")


def drawing(width, kind="inline", wrap=""):
    return (
        f'<w:r><w:drawing><wp:{kind}><wp:extent cx="{width}" cy="300000"/>'
        f"{wrap}</wp:{kind}></w:drawing></w:r>"
    )


@pytest.mark.parametrize(("width", "pages"), [(500000, ["1"]), (5000000, [])])
def test_image_must_fit_its_own_cell(width, pages):
    lower = cell(1667, body="<w:p>" + drawing(width) + "</w:p>") + cell(3333)
    assert values(facts(table(lower=lower)), "referencePageCount") == pages


@pytest.mark.parametrize(
    ("wrap", "pages"),
    [
        ("<wp:wrapNone/>", ["1"]),
        ("<wp:wrapSquare/>", []),
        ("<wp:wrapNone/><wp:wrapTight/>", []),
        ("", []),
    ],
)
def test_only_explicit_non_wrapping_anchor_can_leave_flow_unchanged(wrap, pages):
    body = "<w:p>" + drawing(1270000, "anchor", wrap) + run("Body", fonts()) + "</w:p>"
    assert values(facts(body), "referencePageCount") == pages


@pytest.mark.parametrize(
    ("dimensions", "pages"),
    [
        ("width:147.4pt;height:29.9pt", ["1"]),
        ("width:147.4pt;height:29.9pt;position:absolute", []),
        ("width:900pt;height:29.9pt", []),
        ("width:50%;height:20pt", []),
        ("width:90pt;width:40pt;height:20pt", []),
    ],
)
def test_inline_math_uses_only_exact_preview_geometry(dimensions, pages):
    obj = (
        '<w:r><w:object xmlns:o="urn:schemas-microsoft-com:office:office">'
        f'<v:shape id="s" style="{dimensions}"><v:imagedata r:id="rImage"/></v:shape>'
        '<o:OLEObject Type="Embed" ProgID="Equation.DSMT4" ShapeID="s" DrawAspect="Content" '
        'r:id="rObject"/></w:object></w:r>'
    )
    body = "<w:p>" + run("x", fonts()) + obj + run(" (1.1)", fonts()) + "</w:p>"
    fs = facts(body)
    assert values(fs, "referencePageCount") == pages


def test_width_report_does_not_confuse_grid_hints_with_measured_width(tmp_path):
    path = tmp_path / "synthetic.docx"
    body = table() + table().replace('w:type="pct" w:w="5000"', 'w:type="dxa" w:w="8470"', 1)
    body += table().replace('w:type="pct" w:w="5000"', 'w:type="auto" w:w="0"', 1)
    path.write_bytes(
        DocxBuilder(body=body + section_properties(width=11906, left=1985, right=1701)).build()
    )
    report = inspect_template(path)
    assert [(t["basis"], t["excessPoints"]) for t in report["tableWidths"]] == [
        ("PERCENT", 0),
        ("DECLARED", 12.5),
        ("GRID_HINT", 39),
    ]
    assert report["referencePageCount"] is None


def test_reject_malformed_untrusted_or_changed_pack(tmp_path):
    source = tmp_path / "source.docx"
    data = DocxBuilder(body=p("Private") + section_properties()).build()
    source.write_bytes(data)
    folder = tmp_path / "candidate"
    folder.mkdir()
    with pytest.raises(ValueError, match="Empty"):
        font_pack_digest(folder)
    face = folder / "unreadable.ttf"
    face.write_bytes(b"not a font")
    first = font_pack_digest(folder)
    with pytest.raises(ValueError, match="Unreadable"):
        inspect_template(source, font_dir=folder)
    face.write_bytes(b"changed")
    with pytest.raises(ValueError, match="mismatch"):
        inspect_template(source, font_dir=folder, expected_font_digest=first)
    (folder / "link.ttf").symlink_to(face)
    with pytest.raises(ValueError, match="Unsupported"):
        font_pack_digest(folder)
    assert source.read_bytes() == data


def test_indent_overhang_must_fit_on_physical_sheet():
    assert values(facts(p("Text", '<w:ind w:left="-284"/>')), "referencePageCount") == ["1"]
    assert not values(
        facts(p("Text", '<w:ind w:left="-284"/>'), section_properties(left=120)),
        "referencePageCount",
    )


def synthetic_font(path):
    # A tiny test face with a deliberately empty .notdef glyph. No host fonts.
    from fontTools.fontBuilder import FontBuilder
    from fontTools.pens.ttGlyphPen import TTGlyphPen

    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder([".notdef", "space", "A"])
    fb.setupCharacterMap({32: "space", 65: "A"})
    pen = TTGlyphPen(None)
    empty = pen.glyph()
    pen.moveTo((0, 0))
    pen.lineTo((300, 700))
    pen.lineTo((600, 0))
    pen.closePath()
    fb.setupGlyf({".notdef": empty, "space": empty, "A": pen.glyph()})
    fb.setupHorizontalMetrics(dict.fromkeys([".notdef", "space", "A"], (620, 0)))
    fb.setupHorizontalHeader(ascent=800, descent=-200)
    fb.setupNameTable(
        {
            "familyName": "Fixture Test",
            "styleName": "Regular",
            "fullName": "Fixture Test Regular",
            "psName": "FixtureTest-Regular",
        }
    )
    fb.setupOS2(sTypoAscender=800, sTypoDescender=-200, usWinAscent=800, usWinDescent=200)
    fb.setupPost()
    fb.save(path)


@pytest.mark.parametrize(
    ("font", "word", "reason"),
    [
        ("Fixture Test", "A A", "REFERENCE_V1"),
        ("Fixture Test", "B", "LAYOUT_GLYPH_MISSING"),
        ("Fixture Test", "كلمة", "LAYOUT_GLYPH_MISSING"),
        ("Times New Roman", "A", "LAYOUT_FONT_UNAVAILABLE"),
    ],
)
def test_separate_trial_checks_actual_cmap_and_never_changes_verdict(tmp_path, font, word, reason):
    folder = tmp_path / "fonts"
    folder.mkdir()
    synthetic_font(folder / "test.ttf")
    path = tmp_path / "fixture.docx"
    path.write_bytes(DocxBuilder(body=p(word, font=font) + section_properties()).build())
    digest = font_pack_digest(folder)
    result = inspect_template(path, font_dir=folder, expected_font_digest=digest)
    assert result["fontTrial"]["reason"] == reason
    assert result["fontTrial"]["pages"] == (1 if reason == "REFERENCE_V1" else None)
    assert result["fontTrial"]["docxEvidence"] is False
    assert result["reason"] == "LAYOUT_FONT_UNAVAILABLE"
    assert result["referencePageCount"] is None
    assert font_pack_digest(folder) == digest


@pytest.mark.parametrize(
    ("last_spacing", "after"),
    [
        ("", "6"),
        ('<w:pPr><w:spacing w:after="0" w:beforeAutospacing="0"/></w:pPr>', "0"),
    ],
)
def test_single_row_combines_first_and_last_spacing_with_emphasis(last_spacing, after):
    look = LOOK.replace('lastRow="0"', 'lastRow="1"')
    first = (
        '<w:tblStylePr w:type="firstRow"><w:pPr>'
        '<w:spacing w:before="240" w:after="120" w:line="360" w:lineRule="exact"/>'
        "</w:pPr><w:rPr><w:i/></w:rPr></w:tblStylePr>"
    )
    last = '<w:tblStylePr w:type="lastRow">' + last_spacing + "<w:rPr><w:b/></w:rPr></w:tblStylePr>"
    single = table(STYLE + look).split("</w:tr>")[0] + "</w:tr></w:tbl>"
    data = DocxBuilder(
        body=single + section_properties(),
        styles=styles_part(
            style("Shading", style_type="table", name="Shading", extra=first + last)
        ),
    ).build()
    result = analyze(
        AnalysisRequest("test", data, hashlib.sha256(data).hexdigest(), retain_text=False)
    )
    fs = json.loads(result.artifact.content)["factSet"]
    assert values(fs, "spacingBefore") == ["12"]
    assert values(fs, "spacingAfter") == [after]
    assert values(fs, "lineSpacing") == ["18"]
    assert values(fs, "lineSpacingMode") == ["EXACT"]
    assert values(fs, "bold") == [True]
    assert values(fs, "italic") == [True]
