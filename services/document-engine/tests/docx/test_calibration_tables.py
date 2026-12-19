"""Synthetic OOXML profiles with a real worker, plus table geometry boundary checks."""

import io
from copy import deepcopy
from types import SimpleNamespace

import pytest

from app.docx.calibration_tables import adjust_tables, table_insets
from app.docx.document import read_document
from app.docx.limits import AnalyzerLimits
from app.docx.package import DocxPackage
from app.docx.warnings import WarningCollector
from tests.docx.builder import DocxBuilder, section_properties, settings_part, style, styles_part
from tests.docx.test_complex_layout import cell
from tests.docx.test_thesis_layout import p

COMPAT = '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat>'
PAD = '<w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr>'
RULES = '<w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/></w:tblBorders>'
NODE = "main/body/tbl:1"


def fixture(
    *,
    compat=COMPAT,
    pad=PAD,
    props="",
    rules=RULES,
    extra="",
    named=False,
    duplicate=False,
    grid="",
):
    face = p("A", font="Fixture Test")
    cells = cell(2000, body=face, unit="dxa", extra=extra) + cell(2000, body=face, unit="dxa")
    entry = style("NormalTable", style_type="table", default=not named, extra=pad)
    if named:
        props += '<w:tblStyle w:val="NormalTable"/>'
    return DocxBuilder(
        body=f'<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="4000"/>{rules}{props}</w:tblPr>{grid}<w:tr>{cells}</w:tr></w:tbl>'
        + section_properties(),
        styles=styles_part(entry * (2 if duplicate else 1)) if pad else None,
        settings=settings_part(compat) if compat else None,
    ).build()


def read(data):
    limits = AnalyzerLimits.default()
    warnings = WarningCollector(limits)
    package = DocxPackage.open(io.BytesIO(data), limits, warnings)
    try:
        doc = read_document(package, limits, warnings)
        return table_insets(package, doc.context.namespaces, doc.model)
    finally:
        package.close()


@pytest.mark.parametrize(
    "kwargs",
    [
        {"compat": ""},
        {"compat": COMPAT.replace("14", "15")},
        {"compat": COMPAT + COMPAT},
        {"compat": COMPAT.replace("office/word", "other")},
        {"props": "<w:tblCellMar/>"},
        {"extra": "<w:tcMar/>"},
        {"props": "<w:tblCellSpacing/>"},
        {"props": '<w:tblInd w:type="dxa" w:w="90"/>'},
        {"rules": ""},
        {"pad": ""},
        {"pad": PAD.replace("108", "109", 1)},
        {"pad": PAD.replace("dxa", "pct")},
        {"pad": PAD.replace("left", "start")},
        {"pad": PAD.replace("108", "0")},
        {"pad": PAD + PAD},
        {"pad": PAD + "<w:tcMar/>"},
        {"duplicate": True},
    ],
)
def test_unsupported_cases_do_not_apply_margins(kwargs):
    assert read(fixture(**kwargs)) == {}


@pytest.mark.parametrize("named", [False, True])
def test_style_lookup(named):
    assert read(fixture(named=named)) == {NODE: 108}


def example(kind="dxa", rtl=False, align=None):
    loc = SimpleNamespace(node_id="first")
    nodes = [SimpleNamespace(locator=loc)]
    row = {"id": 0, "boxWidth": 0, "first": 0, "hanging": 0, "left": 0, "right": 0}
    item = {"x": 0, "tail": 0, "widths": [100, 100], "cells": [{"span": 2, "items": [row]}]}
    section = {"left": 72, "right": 72, "items": [item]}
    t = SimpleNamespace(
        locator=SimpleNamespace(node_id=NODE),
        rows=[SimpleNamespace(cells=[SimpleNamespace(paragraph_ids=["first"])])],
        alignment=align,
        outer_rules=(4, 4),
        width_type=kind,
        width_twips=5000,
        rtl=rtl,
        grid=(2108, 2108),
    )
    return {"sections": [section]}, nodes, SimpleNamespace(tables=[t]), {NODE: 108}


@pytest.mark.parametrize(
    ("kind", "rtl", "align", "x", "tail", "width"),
    [
        ("dxa", True, None, 5.4, -5.4, 200),
        ("auto", False, "start", -5.4, 5.4, 200),
        ("pct", True, "center", -5.4, -5.4, 210.8),
        ("pct", False, None, -5.4, -5.4, 210.8),
    ],
)
def test_table_content_edge_and_total_width(kind, rtl, align, x, tail, width):
    args = example(kind, rtl, align)
    assert adjust_tables(*args) == [NODE]
    item = args[0]["sections"][0]["items"][0]
    assert (item["x"], item["tail"], sum(item["widths"])) == pytest.approx((x, tail, width))
    assert x + tail + width == pytest.approx(200)
    row = item["cells"][0]["items"][0]
    assert row["left"] == row["right"] == pytest.approx(2.4)


@pytest.mark.parametrize("case", ["edge", "small", "not-fit", "grid", "alignment", "borderless"])
def test_skip_without_partial_mutation(case):
    args = example("pct")
    data, nodes, model, margins = args
    section = data["sections"][0]
    item = section["items"][0]
    if case == "edge":
        section["left"] = 4
    elif case == "small":
        model.tables[0].width_type = "dxa"
        item["widths"] = [10, 190]
    elif case == "not-fit":
        item["cells"][0]["items"][0]["boxWidth"] = 201
    elif case == "grid":
        model.tables[0].grid = (2000, 2000)
    elif case == "alignment":
        model.tables[0].alignment = "right"
    else:
        item["noHorizontalEdges"] = True
    before = deepcopy(data)
    assert adjust_tables(data, nodes, model, margins) == []
    assert data == before


GRID = '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>'
NIL = (
    "<w:tcBorders>"
    + "".join(f'<w:{side} w:val="nil"/>' for side in ("top", "left", "bottom", "right"))
    + "</w:tcBorders>"
)


@pytest.mark.parametrize("extra", ["", NIL])
def test_explicit_grid_with_unruled_default_style(extra):
    assert read(
        fixture(rules="", grid=GRID, extra=extra, props='<w:tblInd w:type="dxa" w:w="93"/>')
    ) == {NODE: 108}


@pytest.mark.parametrize(
    "options",
    [
        {"grid": GRID.replace("2000", "1999", 1)},
        {"props": "<w:tblBorders/>"},
        {"extra": NIL.replace("nil", "single", 1)},
        {"extra": '<w:tcBorders><w:top w:val="nil"/></w:tcBorders>'},
        {"pad": PAD + '<w:basedOn w:val="Other"/>'},
        {"pad": PAD.replace("</w:tblPr>", "<w:tblBorders/></w:tblPr>")},
        {"named": True},
    ],
)
def test_uncertain_grid_retains_control_geometry(options):
    assert read(fixture(**{"rules": "", "grid": GRID, **options})) == {}


@pytest.mark.parametrize(("align", "delta"), [(None, -5.4), ("center", 0)])
def test_borderless_grid_preserves_width_and_center(align, delta):
    args = example(align=align)
    args[2].tables[0].outer_rules = (None, None)
    item = args[0]["sections"][0]["items"][0]
    item.update(x=4.65, tail=-4.65)
    assert adjust_tables(*args) == [NODE]
    assert item["noHorizontalEdges"] is True
    assert item["x"] == pytest.approx(4.65 + delta)
    assert item["tail"] == pytest.approx(-item["x"])
    assert item["widths"] == [100, 100]
    assert item["cells"][0]["items"][0]["left"] == pytest.approx(2.4)
