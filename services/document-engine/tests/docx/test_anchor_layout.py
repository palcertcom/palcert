"""Synthetic document geometry. Never embed templates or unlicensed fonts."""

import pytest

from app.docx.layout_preflight import inspect_template
from app.docx.namespaces import NS_WORD_2010_DRAWING
from tests.docx.builder import DocxBuilder, W, section_properties, settings_part
from tests.docx.test_thesis_layout import FONT, facts, fonts, p, values


def anchor(mode="bothSides", x=0, y=0, width=80, height=120, extra=""):
    wrap = "<wp:wrapNone/>" if mode == "none" else f'<wp:wrapSquare wrapText="{mode}"/>'
    return (
        "<w:drawing><wp:anchor>"
        f'<wp:positionH relativeFrom="column"><wp:posOffset>{x * 12700}</wp:posOffset></wp:positionH>'
        f'<wp:positionV relativeFrom="paragraph"><wp:posOffset>{y * 12700}</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{width * 12700}" cy="{height * 12700}"/>{wrap}{extra}'
        "</wp:anchor></w:drawing>"
    )


def owner(obj, more=""):
    return (
        "<w:p><w:pPr><w:rPr>" + fonts() + "</w:rPr></w:pPr><w:r>" + obj + "</w:r>" + more + "</w:p>"
    )


def box(font=FONT, fit="noAutofit"):
    return anchor(
        "none",
        width=200,
        extra=(
            f'<wps:wsp xmlns:wps="{NS_WORD_2010_DRAWING}"><wps:txbx><w:txbxContent>'
            + p("Confidential", font=font)
            + p("Second")
            + f"</w:txbxContent></wps:txbx><wps:bodyPr><a:{fit}/></wps:bodyPr></wps:wsp>"
        ),
    )


def inspect(tmp_path, body, **kwargs):
    doc = tmp_path / "trial.docx"
    data = DocxBuilder(body=body + section_properties(), **kwargs).build()
    doc.write_bytes(data)
    result = inspect_template(doc, names=True)
    assert doc.read_bytes() == data
    assert "Confidential" not in str(result)
    return result


def test_overlay_is_measured_once_and_has_no_body_markers(tmp_path):
    obj = box()
    alternate = f'<mc:AlternateContent><mc:Choice Requires="wps">{obj}</mc:Choice><mc:Fallback>{obj}</mc:Fallback></mc:AlternateContent>'
    body = owner(alternate) + p("Body")
    result = inspect(tmp_path, body)
    assert result["features"]["textboxParagraphs"] == 2
    assert result["reason"] == "REFERENCE_V1"
    assert values(facts(body), "referencePageCount") == ["1"]
    changed = alternate.replace("Second", "Other", 1)
    assert inspect(tmp_path, owner(changed) + p("Body"))["reason"] == "LAYOUT_INCOMPLETE"


@pytest.mark.parametrize(
    ("obj", "reason"),
    [
        (box("Missing family"), "LAYOUT_FONT_UNAVAILABLE"),
        (box(fit="spAutoFit"), "LAYOUT_COMPLEX_OBJECT"),
        (
            box().replace("<wps:bodyPr>", '<wps:bodyPr rot="60">'),
            "LAYOUT_COMPLEX_OBJECT",
        ),
        (anchor(x=550), "LAYOUT_GEOMETRY_UNKNOWN"),
        (anchor(x=140), "LAYOUT_WRAP_UNRESOLVED"),
        (anchor(height=19), "LAYOUT_WRAP_UNRESOLVED"),
        (anchor("invalid"), "LAYOUT_COMPLEX_OBJECT"),
        (anchor() + anchor(), "LAYOUT_WRAP_UNRESOLVED"),
        (anchor().replace('relativeFrom="column"', 'relativeFrom="page"'), "LAYOUT_COMPLEX_OBJECT"),
    ],
)
def test_cannot_certify_uncertain_flows(tmp_path, obj, reason):
    result = inspect(tmp_path, owner(obj) + p("Confidential"))
    assert result["reason"] == reason
    assert result["referencePageCount"] is None


@pytest.mark.parametrize(
    ("mode", "x"), [("right", 0), ("left", 365), ("largest", 20), ("bothSides", 0)]
)
def test_bounded_square_with_one_corridor(mode, x):
    assert values(facts(owner(anchor(mode, x)) + p("Body")), "referencePageCount") == ["1"]


def test_blank_clearance_and_central_square(tmp_path):
    obj = anchor(x=150, height=45)
    body = owner(obj) + owner("") * 4 + p("Body")
    assert inspect(tmp_path, body)["reason"] == "REFERENCE_V1"


def test_square_on_hard_separator():
    body = p("Body") + owner(anchor(width=420), '<w:r><w:br w:type="page"/></w:r>') + p("Next")
    assert values(facts(body), "referencePageCount") == ["2"]


@pytest.mark.parametrize("align", ["center", "left", "right", "end", "start", "decimal"])
def test_tabs_use_actual_stops_and_do_not_print_control_codes(tmp_path, align):
    body = (
        f'<w:p><w:pPr><w:tabs><w:tab w:val="{align}" w:pos="2000"/></w:tabs></w:pPr>'
        f"<w:r><w:rPr>{fonts()}</w:rPr><w:t>A</w:t><w:tab/><w:t>B</w:t><w:tab/><w:t>C</w:t></w:r></w:p>"
    )
    result = inspect(tmp_path, body, settings=settings_part('<w:defaultTabStop w:val="720"/>'))
    assert result["reason"] == (
        "LAYOUT_BREAK_UNSUPPORTED" if align == "decimal" else "REFERENCE_V1"
    )


@pytest.mark.parametrize(
    ("fmt", "label", "family", "reason"),
    [
        ("decimal", "%1.", FONT, "REFERENCE_V1"),
        ("lowerLetter", "(%1)", FONT, "REFERENCE_V1"),
        ("upperLetter", "%1-", FONT, "REFERENCE_V1"),
        ("bullet", "*", FONT, "REFERENCE_V1"),
        ("bullet", "*", "Uninstalled", "LAYOUT_FONT_UNAVAILABLE"),
        ("decimal", "%2.", FONT, "LAYOUT_NUMBERING_UNSUPPORTED"),
        ("upperRoman", "%1.", FONT, "LAYOUT_NUMBERING_UNSUPPORTED"),
    ],
)
def test_list_marker_has_its_own_font_and_geometry(tmp_path, fmt, label, family, reason):
    numbering = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        f'<w:start w:val="1"/><w:numFmt w:val="{fmt}"/><w:lvlText w:val="{label}"/>'
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>'
        f"<w:rPr>{fonts(family)}</w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    prop = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
    result = inspect(tmp_path, p("One", prop) + p("Two", prop), numbering=numbering)
    assert result["reason"] == reason
    assert result["fontInventory"]["missingFaceCount"] == int(family != FONT)


@pytest.mark.parametrize("mode", ["exact", "atLeast"])
def test_fixed_spacing_and_small_blank_marks(mode):
    blank = '<w:p><w:pPr><w:rPr><w:sz w:val="2"/></w:rPr></w:pPr></w:p>'
    body = blank + p("Body", f'<w:spacing w:lineRule="{mode}" w:line="400"/>')
    assert values(facts(body), "referencePageCount") == ["1"]


def test_explicit_edges_are_not_empty_paragraphs():
    br = '<w:br w:type="page"/>'
    body = (
        p("Start")
        + f"<w:p><w:r><w:rPr>{fonts()}</w:rPr>{br}<w:t>Body</w:t>{br}</w:r></w:p>"
        + p("End")
    )
    assert values(facts(body), "referencePageCount") == ["3"]


def test_reflow_displaces_text_but_fixed_box_does_not(tmp_path, monkeypatch):
    from app.docx import reference_layout

    render = reference_layout._render
    positions = []

    def record(*args):
        layout = render(*args)
        positions.append(tuple(layout.top_millipoints.values()))
        return layout

    monkeypatch.setattr(reference_layout, "_render", record)
    for obj in ("", box(), anchor("right", width=300, height=200)):
        result = inspect(tmp_path, owner(obj) + p("Word " * 14) + p("End"))
        assert result["reason"] == "REFERENCE_V1"
    plain, overlay, wrapped = positions
    assert len(plain) == 3 and overlay == plain
    assert plain[:2] == wrapped[:2] and wrapped[-1] > plain[-1]


@pytest.mark.parametrize(
    ("width", "align", "pages"),
    [(9600, "left", ["1"]), (10800, "center", ["1"]), (10800, "left", []), (12000, "center", [])],
)
def test_declared_table_can_use_margins_only_within_paper(width, align, pages):
    from tests.docx.test_complex_layout import cell

    body = (
        f'<w:tbl><w:tblPr><w:tblW w:w="{width}" w:type="dxa"/><w:jc w:val="{align}"/></w:tblPr>'
        f'<w:tblGrid><w:gridCol w:w="{width}"/></w:tblGrid><w:tr>'
        + cell(width, unit="dxa")
        + "</w:tr></w:tbl>"
    )
    assert values(facts(body), "referencePageCount") == pages


@pytest.mark.parametrize(("width", "pages"), [(470, ["1"]), (530, [])])
def test_standalone_picture_must_fit_sheet(width, pages):
    from tests.docx.test_complex_layout import drawing

    body = "<w:p>" + drawing(width * 12700) + "</w:p>" + p("End")
    assert values(facts(body), "referencePageCount") == pages


def test_blocked_wrap_cannot_be_rescued_by_partial_matches(tmp_path):
    from tests.docx.test_complex_layout import table

    for shape, body in [
        (anchor("right", width=300, height=40), p("Word " * 14)),
        (anchor("right"), table()),
        (anchor("right", extra='<a:xfrm rot="90"/>'), p("word")),
        (anchor("right", extra='<wp:effectExtent l="-5"/>'), p("word")),
    ]:
        result = inspect(tmp_path, owner(shape) + body)
        assert result["referencePageCount"] is None


@pytest.mark.parametrize(
    "feature", ["one-side", "two-sides", "cross-edge", "box", "glyph", "missing-face", "table"]
)
def test_worker_matches_isolated_result_and_never_returns_text(tmp_path, monkeypatch, feature):
    import json

    from app.docx import layout_worker, reference_layout
    from tests.docx.test_complex_layout import synthetic_font, table

    trial = tmp_path / "fonts"
    trial.mkdir()
    synthetic_font(trial / "face.ttf")
    render = reference_layout._render
    checked = []

    def compare(data, nodes, trial_fonts):
        result = render(data, nodes, trial_fonts)
        direct = layout_worker.layout(json.dumps(data), trial_fonts)
        assert direct.get("reason", "REFERENCE_V1") == result.reason
        assert direct.get("pages") == result.pages
        assert "Confidential" not in json.dumps(direct)
        if "marks" in direct:
            assert all(set(m) == {"id", "edge", "page", "y"} for m in direct["marks"])
        checked.append(result.reason)
        return result

    monkeypatch.setattr(reference_layout, "_render", compare)
    content = {
        "one-side": owner(anchor("right", width=300, height=200)) + p("Word " * 14),
        "two-sides": owner(anchor(x=150)) + p("Body"),
        "cross-edge": owner(anchor("right", width=300, height=40)) + p("Word " * 14),
        "box": owner(box()) + p("A", font="Fixture Test"),
        "glyph": owner(box("Fixture Test")) + p("A", font="Fixture Test"),
        "missing-face": owner(box("Absent")),
        "table": owner(anchor("right")) + table(),
    }[feature]
    path = tmp_path / "case.docx"
    path.write_bytes(DocxBuilder(body=content + section_properties()).build())
    inspect_template(path, font_dir=trial)
    assert len(checked) == 2
    if feature == "glyph":
        assert checked == ["LAYOUT_FONT_UNAVAILABLE", "LAYOUT_GLYPH_MISSING"]
    if feature == "box":
        assert checked == ["LAYOUT_FONT_UNAVAILABLE", "REFERENCE_V1"]
