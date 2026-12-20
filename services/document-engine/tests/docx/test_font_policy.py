"""Synthetic policies and fonts. No installed system fonts or manuscript data."""

import json
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.docx import font_policy as fp
from app.docx.layout_preflight import font_pack_digest, inspect_template
from app.docx.layout_worker import render_spans
from app.docx.reference_layout import Layout
from tests.docx.builder import DocxBuilder, paragraph, section_properties
from tests.docx.test_anchor_layout import box, owner
from tests.docx.test_complex_layout import cell, synthetic_font, table
from tests.docx.test_thesis_layout import FONT, fonts, p

BASE = "Fixture Test"
BOLD = {"family": BASE, "weight": 700, "style": "normal", "mode": "SIMULATE_BOLD"}
ITALIC = {"family": BASE, "weight": 400, "style": "italic", "mode": "SIMULATE_ITALIC"}
SUB = {
    "family": "Absent",
    "weight": 400,
    "style": "normal",
    "mode": "SUBSTITUTE",
    "useFamily": FONT,
}
SCOPE = {"organizationId": "Org1", "standardVersionId": "DocX-v1"}
PIN = "a" * 64


def profile(*rules, pin=PIN, **kw):
    return {**SCOPE, "fontPackSha256": pin, "rules": list(rules), **kw}


def registry(*profiles):
    return json.dumps({"version": 1, "profiles": list(profiles)}).encode()


def select(data):
    return fp.select_policy(data, "Org1", "DocX-v1", PIN)


@pytest.mark.parametrize(
    "bad",
    [
        b"not-json",
        b"[]",
        b"x" * 262145,
        b'{"version":1,"version":1,"profiles":[]}',
        registry(),
        registry(profile(), profile()),
        registry(profile(organizationId="*")),
        registry(profile(standardVersionId="DocX-v2")),
        registry(profile(organizationId="org1")),
        registry(profile(pin="b" * 64)),
        registry(profile(pin="wrong")),
        registry(profile(referencePackSha256="bad")),
        registry(profile(fontDir="wrong-path")),
        registry(profile(*([SUB] * 65))),
        registry(profile(SUB, {**SUB, "family": "absent"})),
        registry(profile({})),
        registry(profile({**BOLD, "weight": 400})),
        registry(profile({**ITALIC, "weight": 700})),
        registry(profile({**SUB, "style": "oblique"})),
        registry(profile({**SUB, "family": "*"})),
        registry(profile({**SUB, "useFamily": "Absent"})),
        registry(profile({**SUB, "family": "Name\n"})),
        registry(profile({**SUB, "weight": 400.0})),
        registry(profile({**SUB, "approved": True})),
        registry(profile({**BOLD, "useFamily": FONT})),
        registry(profile({**SUB, "useFamily": "../file"})),
    ],
)
def test_invalid_profiles_are_never_partially_applied(bad):
    with pytest.raises(ValueError):
        select(bad)


def test_exact_first_no_cascades_or_wrong_variants():
    policy = select(registry(profile(SUB, {**SUB, "family": FONT, "useFamily": BASE})))
    face = ("absent", 400, "normal")
    assert policy.resolve(face, {face, (FONT.lower(), 400, "normal")}).mode == "EXACT"
    assert policy.resolve(face, {(BASE.lower(), 400, "normal")}).mode == "UNAVAILABLE"
    assert policy.resolve(face, {(FONT.lower(), 700, "normal")}).mode == "UNAVAILABLE"
    assert (
        policy.resolve(("absent", 400, "italic"), {(FONT.lower(), 400, "italic")}).mode
        == "UNAVAILABLE"
    )


@pytest.fixture
def setup_case(tmp_path):
    folder = tmp_path / "pack"
    folder.mkdir()
    synthetic_font(folder / "font.ttf")
    pin = font_pack_digest(folder)
    path = tmp_path / "sample.docx"
    config = tmp_path / "profiles.json"

    def create(body, *rules, **kw):
        path.write_bytes(DocxBuilder(body=body + section_properties()).build())
        config.write_bytes(registry(profile(*rules, pin=pin, **kw)))
        return {
            "source": path,
            "font_dir": folder,
            "font_policies": config,
            "organization_id": "Org1",
            "standard_version_id": "DocX-v1",
        }

    return create


def test_concurrent_organization_and_version_isolation(setup_case):
    opts = setup_case(p("Confidential", font="Absent"))
    pin = font_pack_digest(opts["font_dir"])
    profiles = [
        profile(SUB, pin=pin),
        profile(pin=pin, organizationId="Org2"),
        profile(pin=pin, standardVersionId="DocX-v2"),
    ]
    opts["font_policies"].write_bytes(registry(*profiles))
    original = opts["source"].read_bytes()

    def check(i):
        scope = profiles[i]
        args = {
            **opts,
            "organization_id": scope["organizationId"],
            "standard_version_id": scope["standardVersionId"],
        }
        result = inspect_template(**args)
        trial = result["fontPolicyTrial"]
        assert result["referencePageCount"] is None
        assert result["fontTrial"]["pages"] is None
        assert trial["candidatePages"] == (1 if i == 0 else None)
        assert trial["confirmedPages"] is None and trial["docxEvidence"] is False
        assert all(word not in json.dumps(result) for word in ("Confidential", "Absent", FONT))
        return trial["profileSha256"]

    with ThreadPoolExecutor(max_workers=3) as executor:
        ids = list(executor.map(check, [0, 1, 2, 0]))
    assert len(set(ids)) == 3 and ids[0] == ids[-1]
    assert opts["source"].read_bytes() == original


@pytest.mark.parametrize(
    "effect,rule,extra", [("BOLD", BOLD, "<w:b/>"), ("ITALIC", ITALIC, "<w:i/>")]
)
def test_simulated_ink_has_control_and_no_text_changes(
    setup_case, monkeypatch, effect, rule, extra
):
    opts = setup_case(paragraph("A A", run_properties=fonts(BASE) + extra), rule)
    render = fp._render
    calls = []

    def observe(data, *args):
        calls.append(
            [(s["value"], s.get("effect"), s["weight"], s["style"]) for s in render_spans(data)]
        )
        return render(data, *args)

    monkeypatch.setattr(fp, "_render", observe)
    original = opts["source"].read_bytes()
    trial = inspect_template(**opts, names=True)["fontPolicyTrial"]
    assert calls == [[("A A", None, 400, "normal")], [("A A", effect, 400, "normal")]]
    assert trial["simulationGeometryMatches"] is True
    assert trial["candidatePages"] == 1 and trial["confirmedPages"] is None
    assert trial["faces"][0]["mode"] == rule["mode"]
    assert opts["source"].read_bytes() == original


def test_equal_page_count_with_shifted_markers_is_rejected(setup_case, monkeypatch):
    opts = setup_case(paragraph("A", run_properties=fonts(BASE) + "<w:b/>"), BOLD)
    results = iter(
        [
            Layout("REFERENCE_V1", 1, geometry_sha256=PIN),
            Layout("REFERENCE_V1", 1, geometry_sha256="b" * 64),
        ]
    )
    monkeypatch.setattr(fp, "_render", lambda *_: next(results))
    result = inspect_template(**opts)["fontPolicyTrial"]
    assert result["reason"] == "LAYOUT_SIMULATION_GEOMETRY_CHANGED"
    assert result["candidatePages"] is None and result["simulationGeometryMatches"] is False


@pytest.mark.parametrize(
    "text,reason", [("B", "LAYOUT_GLYPH_MISSING"), ("\uf0d8", "LAYOUT_FONT_UNAVAILABLE")]
)
def test_missing_glyph_or_private_symbol_cannot_cross_families(setup_case, text, reason):
    opts = setup_case(p(text, font="Absent"), {**SUB, "useFamily": BASE})
    result = inspect_template(**opts)["fontPolicyTrial"]
    assert result["candidatePages"] is None and result["reason"] == reason


def test_unsupported_control_blocks_ink_simulation(setup_case):
    opts = setup_case(paragraph("B", run_properties=fonts(BASE) + "<w:b/>"), BOLD)
    result = inspect_template(**opts)["fontPolicyTrial"]
    assert result["candidatePages"] is None and result["reason"] == "LAYOUT_GLYPH_MISSING"


def test_incomplete_section_probe_never_produces_count(setup_case):
    first = owner(box("Absent")) + table(lower=cell(1667, body=p("A", font="Absent")) + cell(3333))
    first += p("First", section_properties())
    opts = setup_case(first + p("End", font="Unknown"), SUB)
    result = inspect_template(**opts)["fontPolicyTrial"]
    assert result["sectionProbe"] == {
        "blockedSections": [2],
        "testedSections": 1,
        "reason": "REFERENCE_V1",
        "simulationGeometryMatches": None,
    }
    assert result["candidatePages"] is None and result["confirmedPages"] is None


def test_no_unpinned_or_incomplete_scope(setup_case):
    opts = setup_case(p("Test"))
    with pytest.raises(ValueError, match="organization"):
        inspect_template(**{**opts, "organization_id": None})
    with pytest.raises(ValueError, match="pinned"):
        inspect_template(opts["source"], reference_font_dir=opts["font_dir"])
    with pytest.raises(ValueError, match="mismatch"):
        inspect_template(**opts, reference_font_dir=opts["font_dir"])
    (opts["font_dir"] / "font.ttf").rename(opts["font_dir"] / "changed.ttf")
    with pytest.raises(ValueError, match="No matching"):
        inspect_template(**opts)


def test_exact_comparison_and_pin_integrity(setup_case):
    opts = setup_case(p("A", font=BASE))
    pin = font_pack_digest(opts["font_dir"])
    opts = setup_case(p("A", font=BASE), referencePackSha256=pin)
    with pytest.raises(ValueError, match="requires its pinned"):
        inspect_template(**opts)
    report = inspect_template(**opts, reference_font_dir=opts["font_dir"])
    trial = report["fontPolicyTrial"]
    assert trial["confirmedPages"] == 1 and trial["referenceCheck"] == "MATCH"
    assert report["referencePageCount"] is None and trial["docxEvidence"] is False


def test_changed_reference_geometry_never_confirms_even_same_pages(setup_case, monkeypatch):
    from app.docx import layout_preflight

    opts = setup_case(p("A", font="Absent"), SUB)
    calls = iter(
        [Layout("REFERENCE_V1", 1, geometry_sha256=PIN), Layout("LAYOUT_FONT_UNAVAILABLE")]
    )
    monkeypatch.setattr(layout_preflight, "measure_layout", lambda *_args, **_kw: next(calls))
    trial = inspect_template(**opts)["fontPolicyTrial"]
    assert trial["candidatePages"] == 1 and trial["referenceCheck"] == "DIFFERENT"
    assert trial["confirmedPages"] is None


@pytest.mark.parametrize("symbol,expected", [("\uf0d8", 1), ("\uf0d9", None), ("A", None)])
def test_symbol_only_mapping_checks_exact_code_before_bold(tmp_path, symbol, expected):
    from fontTools.ttLib import TTFont

    from tests.docx.builder import W

    folder = tmp_path / "fonts"
    folder.mkdir()
    font = folder / "symbol.ttf"
    synthetic_font(font)
    with TTFont(font) as f:
        mapping = f["cmap"].tables[-1]
        mapping.platformID = 3
        mapping.platEncID = 0
        mapping.cmap = {0xF0D8: "A"}
        f["cmap"].tables = [mapping]
        f.save(font)
    pin = font_pack_digest(folder)
    config = tmp_path / "profiles.json"
    config.write_bytes(registry(profile(BOLD, pin=pin)))
    numbering = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        f'<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="{symbol}"/>'
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>'
        f"<w:rPr>{fonts(BASE)}<w:b/></w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    prop = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
    path = tmp_path / "bullet.docx"
    data = DocxBuilder(
        body=p("Confidential", prop) + section_properties(), numbering=numbering
    ).build()
    path.write_bytes(data)
    trial = inspect_template(
        path,
        font_dir=folder,
        font_policies=config,
        organization_id="Org1",
        standard_version_id="DocX-v1",
    )["fontPolicyTrial"]
    assert trial["candidatePages"] == expected
    assert trial["reason"] == ("REFERENCE_V1" if expected else "LAYOUT_GLYPH_MISSING")
    assert trial["faceCounts"] == {"EXACT": 1, "SIMULATE_BOLD": 1}
    assert trial["confirmedPages"] is None
    assert path.read_bytes() == data and font_pack_digest(folder) == pin


def test_independent_physical_reference_confirms_identical_geometry(setup_case, tmp_path):
    from fontTools.ttLib import TTFont

    # Build a second test face from an original in-memory test fixture only.
    folder = tmp_path / "control"
    folder.mkdir()
    source = folder / "control.ttf"
    synthetic_font(source)
    with TTFont(source) as font:
        for record in font["name"].names:
            if record.nameID in (1, 4, 6, 16):
                record.string = "Absent".encode(record.getEncoding())
        font.save(source)
    digest = font_pack_digest(folder)
    opts = setup_case(
        p("A A", font="Absent"), {**SUB, "useFamily": BASE}, referencePackSha256=digest
    )
    result = inspect_template(**opts, reference_font_dir=folder, names=True)
    trial = result["fontPolicyTrial"]
    assert trial["faceCounts"] == {"SUBSTITUTE": 1}
    assert trial["referenceCheck"] == "MATCH" and trial["confirmedPages"] == 1
    assert trial["docxEvidence"] is False and result["referencePageCount"] is None


def test_missing_required_face_stays_protected_after_diagnostic(setup_case):
    from tests.docx.test_thesis_layout import facts, values

    body = p("Confidential", font="Absent")
    before = facts(body)
    args = setup_case(body, SUB)
    report = inspect_template(**args)
    assert report["fontPolicyTrial"]["candidatePages"] == 1
    assert not values(before, "referencePageCount")
    assert facts(body) == before


def test_calibration_is_explicit_pinned_and_not_evidence(setup_case):
    opts = setup_case(p("A", font=BASE) * 2)
    source = opts["source"]
    original = source.read_bytes()
    with pytest.raises(ValueError, match="pinned"):
        inspect_template(source, calibrate=True)
    normal = inspect_template(**opts)
    assert "calibrationTrial" not in normal
    result = inspect_template(**opts, calibrate=True)
    trial = result.pop("calibrationTrial")
    assert result == normal and source.read_bytes() == original
    assert trial["docxEvidence"] is False and "confirmedPages" not in trial
    assert trial["candidatePages"] == 1
    assert all(
        set(r) == {"nodeId", "topPt", "section", "page", "endPage"} for r in trial["positions"]
    )


@pytest.mark.parametrize(
    ("spacing", "gap"),
    [
        ('w:line="240" w:lineRule="auto"', 12),
        ('w:line="360" w:lineRule="auto"', 18),
        ('w:line="400" w:lineRule="exact"', 20),
        ('w:line="260" w:lineRule="exact"', 13),
        ('w:line="320" w:lineRule="atLeast"', 16),
        ('w:line="160" w:lineRule="atLeast"', 12),
        ('w:after="100" w:afterAutospacing="1"', 26),
        ('w:after="100" w:afterAutospacing="0"', 17),
    ],
)
def test_calibration_single_line_box(setup_case, spacing, gap):
    opts = setup_case(p("A", f"<w:spacing {spacing}/>", font=BASE) + p("A", font=BASE))
    first, second = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert second["topPt"] - first["topPt"] == pytest.approx(gap, abs=0.001)


@pytest.mark.parametrize(
    ("context", "hidden", "gap"),
    [(False, False, 54), (True, False, 36), (True, True, 12), (False, True, 18)],
)
def test_blank_marks_and_adjacent_spacing_keep_every_locator(setup_case, context, hidden, gap):
    settings = '<w:spacing w:after="120"/>' + ("<w:contextualSpacing/>" if context else "")
    mark = fonts(BASE) + ("<w:vanish/>" if hidden else "")
    blank = f"<w:p><w:pPr>{settings}<w:rPr>{mark}</w:rPr></w:pPr></w:p>"
    opts = setup_case(p("A", settings, font=BASE) + blank * 2 + p("A", font=BASE))
    positions = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert len({v["nodeId"] for v in positions}) == 4
    assert positions[-1]["topPt"] - positions[0]["topPt"] == pytest.approx(gap, abs=0.001)


def test_calibration_only_complete_sections_have_relative_positions(setup_case):
    opts = setup_case(
        p("A", section_properties(), font=BASE)
        + p("X", section_properties(), font="Missing")
        + p("A", font=BASE)
    )
    trial = inspect_template(**opts, calibrate=True)["calibrationTrial"]
    assert trial["candidatePages"] is None and trial["sectionProbe"]["blockedSections"] == [2]
    assert [r["section"] for r in trial["positions"]] == [1, 3]
    for r in trial["positions"]:
        assert r["relativePage"] == r["relativeEndPage"] == 1
        assert "page" not in r and "endPage" not in r


def test_calibration_simulation_drift_discards_positions(setup_case, monkeypatch):
    opts = setup_case(paragraph("A", run_properties=fonts(BASE) + "<w:b/>"), BOLD)
    original = fp._render

    def drift(data, *args):
        if data.get("calibrate") and any(s.get("effect") for s in render_spans(data)):
            return Layout("REFERENCE_V1", 1, {}, {}, "other")
        return original(data, *args)

    monkeypatch.setattr(fp, "_render", drift)
    trial = inspect_template(**opts, calibrate=True)["calibrationTrial"]
    assert trial["reason"] == "LAYOUT_SIMULATION_GEOMETRY_CHANGED"
    assert trial["positions"] == [] and trial["candidatePages"] is None


def test_calibration_minimum_row_height(setup_case):
    body = p("A", font=BASE)
    grid = table(merged=cell(5000, 2, body), lower=cell(1667, body=body) + cell(3333, body=body))
    grid = grid.replace("<w:tr>", '<w:tr><w:trPr><w:trHeight w:val="800"/></w:trPr>', 1)
    trial = inspect_template(**setup_case(grid), calibrate=True)["calibrationTrial"]
    one, two, three = trial["positions"]
    assert two["topPt"] == three["topPt"]
    assert two["topPt"] - one["topPt"] == pytest.approx(40, abs=0.001)


def test_calibration_rtl_punctuation_preserves_original_model(tmp_path):
    from app.docx.calibration import trial_model
    from app.docx.document import read_document
    from app.docx.limits import AnalyzerLimits
    from app.docx.package import DocxPackage
    from app.docx.warnings import WarningCollector

    text = "عنوان: ABC"
    rpr = '<w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Arabic"/><w:rtl/><w:sz w:val="90"/><w:szCs w:val="30"/>'
    body = paragraph(text[:6], run_properties=rpr) + paragraph(text[7:], run_properties=rpr)
    path = tmp_path / "trial.docx"
    path.write_bytes(DocxBuilder(body=body + section_properties()).build())
    limits = AnalyzerLimits.default()
    warnings = WarningCollector(limits)
    with path.open("rb") as stream:
        package = DocxPackage.open(stream, limits, warnings)
        try:
            source = read_document(package, limits, warnings).model
        finally:
            package.close()
    candidate = trial_model(source)
    assert [p.visible_text for p in candidate.paragraphs] == [
        p.visible_text for p in source.paragraphs
    ]
    assert source.paragraphs[0].runs[0].segments[-1].font_size_points == 45
    end = candidate.paragraphs[0].runs[0].segments[-1]
    assert end.font_size_points == 15 and end.font_family == "Arabic"
    assert source.paragraphs[1] == candidate.paragraphs[1]


def test_calibration_respects_strict_spacing_bounds(setup_case):
    opts = setup_case(p("A", '<w:spacing w:line="200" w:lineRule="exact"/>', font=BASE))
    trial = inspect_template(**opts, calibrate=True)["calibrationTrial"]
    assert trial["reason"] == "LAYOUT_SPACING_UNSUPPORTED" and trial["positions"] == []


def test_calibration_requires_external_metrics_for_text(setup_case):
    opts = setup_case(p("A", font=FONT))
    report = inspect_template(**opts, calibrate=True)
    assert report["fontPolicyTrial"]["candidatePages"] == 1
    trial = report["calibrationTrial"]
    assert trial["reason"] == "LAYOUT_METRICS_UNAVAILABLE" and trial["positions"] == []


def test_calibration_manual_break_uses_each_lines_own_size(setup_case):
    first = fonts(BASE).replace('"24"', '"40"')
    body = f"<w:p><w:r><w:rPr>{first}</w:rPr><w:t>A</w:t><w:br/></w:r><w:r><w:rPr>{fonts(BASE)}</w:rPr><w:t>A</w:t></w:r></w:p>"
    opts = setup_case(body + p("A", font=BASE))
    one, two = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert two["topPt"] - one["topPt"] == pytest.approx(32, abs=0.001)


def test_calibration_tab_only_consumes_a_line(setup_case):
    from tests.docx.builder import settings_part

    body = f"<w:p><w:r><w:rPr>{fonts(BASE)}</w:rPr><w:tab/></w:r></w:p>" + p("A", font=BASE)
    opts = setup_case(body)
    opts["source"].write_bytes(
        DocxBuilder(
            body=body + section_properties(),
            settings=settings_part('<w:defaultTabStop w:val="720"/>'),
        ).build()
    )
    one, two = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert two["topPt"] - one["topPt"] == pytest.approx(12, abs=0.001)


@pytest.mark.parametrize(("same_list", "gap"), [(True, 12), (False, 26)])
def test_only_consecutive_members_of_same_list_share_automatic_gap(setup_case, same_list, gap):
    from tests.docx.builder import W

    num = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        '<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="A"/><w:suff w:val="space"/>'
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>'
        f"<w:rPr>{fonts(BASE)}</w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
        '<w:num w:numId="2"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )

    def member(i):
        prop = f'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="{i}"/></w:numPr><w:spacing w:before="100" w:after="100" w:afterAutospacing="1" w:beforeAutospacing="1"/>'
        return p("A", prop, font=BASE)

    body = member(1) + member(1 if same_list else 2)
    opts = setup_case(body)
    opts["source"].write_bytes(DocxBuilder(body=body + section_properties(), numbering=num).build())
    one, two = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert two["topPt"] - one["topPt"] == pytest.approx(gap, abs=0.001)


def marker_probe_case(
    setup_case, *, suffix="tab", symbol="\uf0d8", hanging=360, body_font=BASE, extra="", rtl=False
):
    from tests.docx.builder import W

    num = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        f'<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="{symbol}"/><w:suff w:val="{suffix}"/>'
        f'<w:pPr><w:ind w:left="720" w:hanging="{hanging}"/></w:pPr>'
        f"<w:rPr>{fonts('Private symbol')}<w:b/></w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    prop = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' + (
        "<w:bidi/>" if rtl else ""
    )
    body = p("A", section_properties(), font=BASE) + 2 * p("A", prop, font=body_font) + extra
    opts = setup_case(body, dict(BOLD, family="Private symbol"))
    opts["source"].write_bytes(DocxBuilder(body=body + section_properties(), numbering=num).build())
    return opts


@pytest.mark.parametrize("rtl", [True, False])
def test_conditional_marker_flow_never_becomes_evidence(setup_case, rtl, monkeypatch):
    opts = marker_probe_case(setup_case, rtl=rtl)
    src = opts["source"].read_bytes()
    with pytest.raises(ValueError, match="calibration"):
        inspect_template(**opts, probe_marker_space=True)
    ordinary = inspect_template(**opts, calibrate=True)
    seen = []
    real = fp._render

    def observe(payload, *args):
        for section in payload["sections"]:
            for row in section["items"]:
                if row.get("reserveMarker"):
                    seen.append(
                        (row["label"]["value"], row["label"]["font"], row["spans"][0]["value"])
                    )
        return real(payload, *args)

    monkeypatch.setattr(fp, "_render", observe)
    result = inspect_template(**opts, calibrate=True, probe_marker_space=True)
    probe = result.pop("markerSpaceProbe")
    assert ordinary == result
    assert result["calibrationTrial"]["candidatePages"] is None
    assert result["calibrationTrial"]["sectionProbe"]["blockedSections"] == [2]
    assert probe["conditionalPages"] == 2 and probe["candidatePages"] is None
    assert not probe["docxEvidence"] and not probe["glyphsVerified"]
    assert probe["reason"] == "CONDITIONAL_ON_MARKER_FIT"
    assert [p["page"] for p in probe["positions"]] == [1, 2, 2]
    assert [r["widthPt"] for r in probe["reservations"]] == [18, 18]
    assert seen == [("\uf0d8", "Private symbol", "A")] * 2
    assert "\\uf0d8" not in json.dumps(probe)
    assert opts["source"].read_bytes() == src


@pytest.mark.parametrize(
    "options",
    [
        {"suffix": "space"},
        {"suffix": "nothing"},
        {"symbol": "*"},
        {"hanging": 0},
        {"hanging": 900},
        {"body_font": "Private symbol"},
        {"extra": p("A", font="Missing")},
        {"extra": table(merged=cell(5000, 2, p("A", font="Unknown")))},
    ],
)
def test_marker_probe_is_all_or_nothing(setup_case, options):
    result = inspect_template(
        **marker_probe_case(setup_case, **options), calibrate=True, probe_marker_space=True
    )
    probe = result["markerSpaceProbe"]
    assert (
        probe["conditionalPages"] is None and not probe["positions"] and not probe["reservations"]
    )
    assert not probe["docxEvidence"]


def test_marker_space_never_bypasses_real_glyph_checks(setup_case):
    result = inspect_template(
        **marker_probe_case(setup_case, extra=p("Z", font=BASE)),
        calibrate=True,
        probe_marker_space=True,
    )
    probe = result["markerSpaceProbe"]
    assert probe["reason"] == "LAYOUT_GLYPH_MISSING"
    assert probe["conditionalPages"] is None and probe["positions"] == []


@pytest.mark.parametrize(("rtl", "expected"), [(False, 12), (True, 18)])
def test_empty_mark_direction_independent_of_paragraph(setup_case, rtl, expected):
    mark = fonts(BASE).replace('szCs w:val="24"', 'szCs w:val="36"') + ("<w:rtl/>" if rtl else "")
    blank = f"<w:p><w:pPr><w:bidi/><w:rPr>{mark}</w:rPr></w:pPr></w:p>"
    one, two = inspect_template(**setup_case(blank + p("A", font=BASE)), calibrate=True)[
        "calibrationTrial"
    ]["positions"]
    assert two["topPt"] - one["topPt"] == pytest.approx(expected, abs=0.001)


@pytest.mark.parametrize(("terminator_text", "pages"), [(False, 2), (True, 3)])
def test_adjacent_page_and_section_boundary_requires_empty_terminator(
    setup_case, terminator_text, pages
):
    sep = f'<w:p><w:r><w:rPr>{fonts(BASE)}</w:rPr><w:br w:type="page"/></w:r></w:p>'
    section = section_properties()
    terminal = (
        p("A", section, font=BASE)
        if terminator_text
        else f"<w:p><w:pPr><w:rPr>{fonts(BASE)}</w:rPr>{section}</w:pPr></w:p>"
    )
    opts = setup_case(p("A", font=BASE) + sep + terminal + p("A", font=BASE))
    trial = inspect_template(**opts, calibrate=True)["calibrationTrial"]
    assert len(trial["positions"]) == 4 and trial["candidatePages"] == pages
    assert trial["positions"][-1]["page"] == pages


def test_standalone_break_and_different_text_face_size(setup_case):
    first = fonts(BASE).replace('"24"', '"40"')
    body = f"<w:p><w:r><w:rPr>{first}</w:rPr><w:br/></w:r><w:r><w:rPr>{fonts(BASE)}</w:rPr><w:t>A</w:t></w:r></w:p>"
    opts = setup_case(body + p("A", font=BASE))
    one, two = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert two["topPt"] - one["topPt"] == pytest.approx(32, abs=0.001)


@pytest.mark.parametrize(("no_edges", "gap"), [(True, 18), (False, 18.5)])
def test_explicit_end_spacing_in_cells(setup_case, no_edges, gap):
    props = (
        '<w:tcBorders><w:top w:val="nil"/><w:bottom w:val="nil"/></w:tcBorders>' if no_edges else ""
    )
    body = p("A", '<w:spacing w:after="120"/>', font=BASE)
    grid = table(
        merged=cell(5000, 2, body, extra=props),
        lower=cell(1667, body=body, extra=props) + cell(3333, body=body, extra=props),
    )
    trial = inspect_template(**setup_case(grid), calibrate=True)["calibrationTrial"]
    one, two, _ = trial["positions"]
    assert two["topPt"] - one["topPt"] == pytest.approx(gap, abs=0.001)


def test_trial_start_gap_accounts_for_previous_section(setup_case):
    first = p("A", '<w:spacing w:after="200"/>' + section_properties(), font=BASE)
    blank = f'<w:p><w:pPr><w:spacing w:before="100" w:beforeAutospacing="1"/><w:rPr>{fonts(BASE)}</w:rPr></w:pPr></w:p>'
    trial = inspect_template(**setup_case(first + blank + p("A", font=BASE)), calibrate=True)[
        "calibrationTrial"
    ]
    one, two, three = trial["positions"]
    assert [p["page"] for p in trial["positions"]] == [1, 2, 2]
    assert two["topPt"] - one["topPt"] == pytest.approx(4, abs=0.001)
    assert three["topPt"] - two["topPt"] == pytest.approx(12, abs=0.001)


def test_rtl_punctuation_with_whitespace_keeps_latin_text(setup_case, monkeypatch):
    from app.docx.calibration import trial_model

    seen = []
    original = fp.prepare_layout

    def inspect(model, *args):
        if not seen:
            candidate = trial_model(model)
            before = model.paragraphs[0].runs[0]
            after = candidate.paragraphs[0].runs[0]
            assert before.text == after.text
            offset = 0
            for s in after.segments:
                seen.append((after.text[offset : offset + s.length], s.font_family))
                offset += s.length
        return original(model, *args)

    monkeypatch.setattr(fp, "prepare_layout", inspect)
    props = '<w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Arabic"/><w:rtl/><w:sz w:val="90"/><w:szCs w:val="30"/>'
    inspect_template(**setup_case(paragraph(" (مثال) ABC", run_properties=props)), calibrate=True)
    assert (" (", "Arabic") in seen and any(
        "ABC" in value and face == "Latin" for value, face in seen
    )


def test_marker_probe_no_exception_needed_when_all_faces_exist(setup_case):
    probe = inspect_template(
        **setup_case(p("A", font=BASE)), calibrate=True, probe_marker_space=True
    )["markerSpaceProbe"]
    assert probe["reason"] == "MARKER_PROBE_INELIGIBLE"
    assert probe["conditionalPages"] is None and not probe["positions"]


def test_probe_policy_cannot_be_called_in_regular_mode(tmp_path):
    with pytest.raises(ValueError, match="calibration"):
        fp.policy_trial(
            None,
            None,
            tmp_path,
            select(registry(profile(BOLD))),
            Layout("none"),
            Layout("none"),
            names=False,
            probe_marker_space=True,
        )


@pytest.mark.parametrize("rtl", [False, True])
def test_space_probe_against_a_renderable_private_bullet(setup_case, rtl):
    from fontTools.ttLib import TTFont

    from tests.docx.builder import W

    opts = setup_case(p("A", font=BASE))
    # Put a synthetic private-use glyph in our own tiny test font.
    file = opts["font_dir"] / "font.ttf"
    with TTFont(file) as font:
        for cmap in font["cmap"].tables:
            if cmap.isUnicode():
                cmap.cmap[0xF0D8] = "A"
        font.save(file)
    pin = font_pack_digest(opts["font_dir"])
    numbering = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        '<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="\uf0d8"/><w:suff w:val="tab"/>'
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>'
        f"<w:rPr>{fonts(BASE)}<w:b/></w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    gap = '<w:spacing w:before="100" w:after="100" w:beforeAutospacing="1" w:afterAutospacing="1"/>'
    props = (
        gap
        + '<w:contextualSpacing/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
        + ("<w:bidi/>" if rtl else "")
    )
    blank = f"<w:p><w:pPr>{gap}<w:rPr>{fonts(BASE)}</w:rPr></w:pPr></w:p>"
    body = (p("A " * 36, props, font=BASE) + blank) * 14
    src = DocxBuilder(body=body + section_properties(height=7200), numbering=numbering).build()
    opts["source"].write_bytes(src)
    opts["font_policies"].write_bytes(registry(profile(pin=pin)))
    probe = inspect_template(**opts, calibrate=True, probe_marker_space=True)["markerSpaceProbe"]
    opts["font_policies"].write_bytes(registry(profile(BOLD, pin=pin)))
    actual = inspect_template(**opts, calibrate=True)["calibrationTrial"]
    assert actual["simulationGeometryMatches"] is True
    assert actual["candidatePages"] == probe["conditionalPages"] > 1
    assert len(probe["reservations"]) == 14
    assert actual["positions"] == probe["positions"]
    assert opts["source"].read_bytes() == src


@pytest.mark.parametrize(("multiple", "extra"), [(240, 0), (276, 1.8), (360, 6), (480, 12)])
def test_calibration_inline_drawing_adds_only_extra_leading(setup_case, multiple, extra):
    from tests.docx.test_complex_layout import drawing

    props = f'<w:spacing w:line="{multiple}" w:lineRule="auto"/><w:rPr>{fonts(BASE)}</w:rPr>'
    image = f"<w:p><w:pPr>{props}</w:pPr>{drawing(500000)}</w:p>"
    opts = setup_case(image + p("A", font=BASE))
    plain = inspect_template(**opts)
    report = inspect_template(**opts, calibrate=True)
    trial = report.pop("calibrationTrial")
    assert plain == report and not trial["docxEvidence"]
    start, end = trial["positions"]
    assert end["topPt"] - start["topPt"] == pytest.approx(300000 / 12700 + extra, abs=0.001)


@pytest.mark.parametrize(
    ("spacing", "gap"), [("", 32), ('<w:spacing w:line="440" w:lineRule="exact"/>', 44)]
)
def test_wrapped_line_does_not_inherit_first_runs_size(setup_case, spacing, gap):
    large = fonts(BASE).replace('"24"', '"40"')
    body = f'<w:p><w:pPr>{spacing}</w:pPr><w:r><w:rPr>{large}</w:rPr><w:t>A</w:t></w:r><w:r><w:rPr>{fonts(BASE)}</w:rPr><w:t xml:space="preserve"> A A A A A A A A A</w:t></w:r></w:p>'
    body += p("A", font=BASE)
    opts = setup_case(body)
    opts["source"].write_bytes(DocxBuilder(body=body + section_properties(width=4800)).build())
    start, end = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert end["topPt"] - start["topPt"] == pytest.approx(gap, abs=0.001)


@pytest.mark.parametrize(
    ("source", "size", "top", "bottom"),
    [
        ("style", 8, 1, 1),
        ("direct", 12, 1.5, 1.5),
        ("override", 8, 0.25, 0.25),
        ("cell", 8, 0.25, 1),
        ("direct", 97, 0.25, 0.25),
        ("direct", 1, 0.25, 0.25),
    ],
)
def test_calibration_outer_rules_only_on_boundary_cells(setup_case, source, size, top, bottom):
    from tests.docx.builder import style, styles_part

    border = f'<w:tblBorders><w:top w:val="single" w:sz="{size}"/><w:bottom w:val="single" w:sz="{size}"/></w:tblBorders>'
    prop = border if source == "direct" else '<w:tblStyle w:val="Sample"/>'
    if source == "override":
        prop += '<w:tblBorders><w:top w:val="nil"/></w:tblBorders>'
    extra = '<w:tcBorders><w:top w:val="nil"/></w:tcBorders>' if source == "cell" else ""
    text = p("A", font=BASE)
    row = cell(1667, body=text) + cell(3333, body=text)
    grid = table(props=prop, merged=cell(5000, 2, text, extra=extra), lower=row).replace(
        "</w:tbl>", f"<w:tr>{row}</w:tr></w:tbl>"
    )
    opts = setup_case(grid + text)
    styles = styles_part(
        style("Sample", style_type="table", name="Sample", extra=f"<w:tblPr>{border}</w:tblPr>")
    )
    opts["source"].write_bytes(
        DocxBuilder(body=grid + text + section_properties(), styles=styles).build()
    )
    a, b, c, d, e, f = inspect_template(**opts, calibrate=True)["calibrationTrial"]["positions"]
    assert b["topPt"] == c["topPt"] and d["topPt"] == e["topPt"]
    assert a["topPt"] == pytest.approx(72 + top)
    assert b["topPt"] - a["topPt"] == pytest.approx(12.5)
    assert d["topPt"] - b["topPt"] == pytest.approx(12.5)
    assert f["topPt"] - d["topPt"] == pytest.approx(12 + bottom)


def test_outer_rule_does_not_shrink_content_minimum(setup_case):
    text = p("A", font=BASE)
    prop = '<w:tblBorders><w:top w:val="single" w:sz="8"/></w:tblBorders>'
    grid = table(
        props=prop, merged=cell(5000, 2, text), lower=cell(1667, body=text) + cell(3333, body=text)
    )
    grid = grid.replace("<w:tr>", '<w:tr><w:trPr><w:trHeight w:val="800"/></w:trPr>', 1)
    a, b, _ = inspect_template(**setup_case(grid), calibrate=True)["calibrationTrial"]["positions"]
    assert b["topPt"] - a["topPt"] == pytest.approx(40.5)


@pytest.mark.parametrize("rtl", [True, False])
@pytest.mark.parametrize(
    ("suffix", "indent", "hanging", "expected"),
    [
        ("tab", 720, 360, 18),
        ("tab", 960, 240, 36),
        ("tab", 360, 360, 0),
        ("space", 720, 360, 36),
        ("tab", 120, 360, 6),
    ],
)
def test_tabbed_label_uses_leading_indent_once(
    setup_case, monkeypatch, rtl, suffix, indent, hanging, expected
):
    from tests.docx.builder import W

    numbering = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        f'<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="A"/><w:suff w:val="{suffix}"/>'
        f'<w:pPr><w:ind w:left="{indent}" w:hanging="{hanging}"/></w:pPr>'
        f"<w:rPr>{fonts(BASE)}</w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    props = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' + (
        "<w:bidi/>" if rtl else ""
    )
    body = p("A A A", props, font=BASE)
    opts = setup_case(body)
    opts["source"].write_bytes(
        DocxBuilder(body=body + section_properties(), numbering=numbering).build()
    )
    real = fp._render
    positions = []

    def observe(data, *args):
        if data.get("calibrate"):
            row = data["sections"][0]["items"][0]
            positions.append((row["left"], row["right"], row["hanging"]))
        return real(data, *args)

    monkeypatch.setattr(fp, "_render", observe)
    result = inspect_template(**opts, calibrate=True)
    assert result["calibrationTrial"]["candidatePages"] == 1
    assert positions == [(0, expected, hanging / 20) if rtl else (expected, 0, hanging / 20)]


@pytest.mark.parametrize("options", [{"weight": 400}, {"style": "italic"}, {"useFamily": "Other"}])
def test_regular_bullet_rejects_other_requests(options):
    with pytest.raises(ValueError):
        select(registry(profile(dict(BOLD, mode="REGULAR_BULLET", **options))))


@pytest.mark.parametrize(
    "case", ["supported", "ordinary", "missing", "shared", "other", "unapproved"]
)
def test_regular_bullet_requires_private_label_only(setup_case, monkeypatch, case):
    from fontTools.ttLib import TTFont

    from tests.docx.builder import W

    rule = dict(BOLD, mode="REGULAR_BULLET")
    assert (
        select(registry(profile(rule)))
        .resolve((BASE.lower(), 700, "normal"), {(BASE.lower(), 700, "normal")})
        .mode
        == "EXACT"
    )
    symbol = "A" if case == "ordinary" else "\uf0d9" if case == "unapproved" else "\uf0d8"
    props = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'
    body = p("A", props, font=BASE)
    if case == "shared":
        body += paragraph("A", run_properties=fonts(BASE) + "<w:b/>")
    opts = setup_case(body)
    font = opts["font_dir"] / "font.ttf"
    with TTFont(font) as f:
        for cmap in f["cmap"].tables:
            if cmap.isUnicode():
                if case != "missing":
                    cmap.cmap[0xF0D8] = "A"
                cmap.cmap[0xF0D9] = "A"
        f.save(font)
    pin = font_pack_digest(opts["font_dir"])
    opts["font_policies"].write_bytes(registry(profile(rule, pin=pin)))
    name = "Other" if case == "other" else BASE
    num = (
        f'<w:numbering xmlns:w="{W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
        f'<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="{symbol}"/>'
        '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>'
        f"<w:rPr>{fonts(name)}<w:b/></w:rPr></w:lvl></w:abstractNum>"
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>'
    )
    opts["source"].write_bytes(DocxBuilder(body=body + section_properties(), numbering=num).build())
    real = fp._render
    seen = []

    def observe(data, *args):
        if data.get("calibrate"):
            label = data["sections"][0]["items"][0]["label"]
            seen.append((label["value"], label["weight"], label.get("effect")))
        return real(data, *args)

    monkeypatch.setattr(fp, "_render", observe)
    result = inspect_template(**opts, calibrate=True)
    assert result["fontPolicyTrial"]["candidatePages"] is None
    assert result["fontTrial"]["pages"] is None
    trial = result["calibrationTrial"]
    assert trial["docxEvidence"] is False
    if case == "supported":
        assert trial["candidatePages"] == 1
        assert seen == [(symbol, 400, None)]
        assert trial["faceCounts"]["REGULAR_BULLET"] == 1
    else:
        assert trial["candidatePages"] is None and not trial["positions"]
        assert trial["reason"] == (
            "LAYOUT_GLYPH_MISSING" if case == "missing" else "LAYOUT_FONT_UNAVAILABLE"
        )


def test_approved_exceptions_are_optional_and_scoped(setup_case):
    times = dict(SUB, family="Times", useFamily="Times New Roman")
    bullet = dict(BOLD, family="Wingdings", mode="REGULAR_BULLET")
    italic = dict(ITALIC, family="Simplified Arabic")
    select(
        registry(profile(times, dict(times, weight=700), bullet, italic))
    ).require_approved_rules()
    opts = setup_case(p("A", font=BASE), times)
    result = inspect_template(**opts, approved_calibration=True)
    assert result["calibrationTrial"]["policyScope"] == "PHASE3_V1"
    assert result["calibrationTrial"]["docxEvidence"] is False
    assert "policyScope" not in inspect_template(**opts, calibrate=True)["calibrationTrial"]
    with pytest.raises(ValueError, match="reserve"):
        inspect_template(**opts, approved_calibration=True, probe_marker_space=True)


@pytest.mark.parametrize(
    "rule",
    [
        dict(SUB, family="Times", useFamily="Another"),
        dict(SUB, family="Times", style="italic", useFamily="Times New Roman"),
        dict(BOLD, family="Wingdings"),
        dict(BOLD, family="Wingdings 2", mode="REGULAR_BULLET"),
        ITALIC,
        SUB,
    ],
)
def test_approved_profile_rejects_even_unused_exceptions(setup_case, rule):
    with pytest.raises(ValueError, match="Unsupported phase 3"):
        inspect_template(**setup_case(p("A", font=BASE), rule), approved_calibration=True)


def test_approved_calibration_table_margins_are_opt_in(setup_case):
    from tests.docx.test_calibration_tables import NODE, fixture

    opts = setup_case(p("A", font=BASE))
    original = fixture()
    opts["source"].write_bytes(original)
    control = inspect_template(**opts, calibrate=True)
    measured = inspect_template(**opts, approved_calibration=True)
    trial = measured.pop("calibrationTrial")
    baseline = control.pop("calibrationTrial")
    assert measured == control and opts["source"].read_bytes() == original
    assert trial["profile"] == "LINE_BOX_TRIAL_V5"
    assert trial["adjustedTables"] == [NODE]
    assert trial["candidatePages"] == baseline["candidatePages"] == 1
    assert trial["docxEvidence"] is False and "adjustedTables" not in baseline


def test_approved_borderless_trial_has_separate_profile(setup_case):
    from tests.docx.test_calibration_tables import GRID, NODE, fixture

    opts = setup_case(p("A", font=BASE))
    original = fixture(rules="", grid=GRID)
    opts["source"].write_bytes(original)
    control = inspect_template(**opts, calibrate=True)
    result = inspect_template(**opts, approved_calibration=True)
    trial = result.pop("calibrationTrial")
    assert "borderlessTables" not in control.pop("calibrationTrial")
    assert control == result and opts["source"].read_bytes() == original
    assert trial["profile"] == "LINE_BOX_TRIAL_V6"
    assert trial["borderlessTables"] == trial["adjustedTables"] == [NODE]
    assert trial["candidatePages"] == 1 and trial["docxEvidence"] is False


def test_same_picture_keeps_each_anchor_without_changing_flow(setup_case):
    from tests.docx.test_anchor_layout import anchor

    def picture(y):
        return owner(anchor("none", y=y, extra='<a:blip r:embed="rId5"/>')).replace(FONT, BASE)

    opts = setup_case(picture(0) + picture(-1000) + picture(-120) + p("A", font=BASE))
    data = opts["source"].read_bytes()
    control = inspect_template(**opts, calibrate=True)
    result = inspect_template(**opts, approved_calibration=True)
    trial = result.pop("calibrationTrial")
    baseline = control.pop("calibrationTrial")
    assert control == result and opts["source"].read_bytes() == data
    assert "pictureProjections" not in baseline
    assert baseline["positions"] == trial["positions"]
    rows = trial["pictureProjections"]
    assert [r["placement"] for r in rows] == ["INSIDE", "OFF_PAGE", "PARTIAL"]
    assert {r["nodeId"] for r in rows} == set(trial["objects"])
    assert rows[1]["boundsPt"][3] < 0 and trial["docxEvidence"] is False
    assert "rId5" not in str(rows)


@pytest.mark.parametrize(
    "extra",
    [
        '<a:blip r:link="rId5"/>',
        '<a:blip r:embed="rId5"/><a:blip r:embed="rId6"/>',
        '<a:blip r:embed="rId5"/><a:xfrm rot="90"/>',
    ],
)
def test_unsupported_picture_geometry_does_not_guess_bounds(setup_case, extra):
    from tests.docx.test_anchor_layout import anchor

    body = owner(anchor("none", extra=extra)).replace(FONT, BASE) + p("A", font=BASE)
    trial = inspect_template(**setup_case(body), approved_calibration=True)["calibrationTrial"]
    assert "pictureProjections" not in trial
    assert len(trial["objects"]) == 1


def test_approved_toc_links_are_local_and_private(setup_case):

    def link(target, extra="", reference=None):
        return (
            f'<w:p><w:hyperlink w:anchor="_Toc{target}"{extra}>'
            '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
            "<w:r><w:instrText> PAGE</w:instrText></w:r>"
            "<w:r><w:instrText>REF _</w:instrText></w:r>"
            f"<w:r><w:instrText>Toc{reference or target} </w:instrText></w:r>"
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
            '<w:r><w:t>A</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
            "</w:hyperlink></w:p>"
        )

    body = (
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        "<w:r><w:instrText>TOC </w:instrText></w:r>"
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>'
        + link("Secret")
        + link("Found")
        + link("External", ' r:id="rId7"')
        + link("Mismatch", reference="Different")
        + '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
        + link("Outside")
        + '<w:p><w:bookmarkStart w:id="1" w:name="_TocFound"/><w:bookmarkEnd w:id="1"/></w:p>'
        + p("A", font=BASE)
    )
    opts = setup_case(body)
    original = opts["source"].read_bytes()
    report = inspect_template(**opts, approved_calibration=True)
    trial = report["calibrationTrial"]
    assert trial["unresolvedTocLinks"] == {"paragraphCount": 1, "sampleNodeIds": ["main/body/p:2"]}
    assert "Secret" not in str(report)
    assert "unresolvedTocLinks" not in inspect_template(**opts, calibrate=True)["calibrationTrial"]
    assert opts["source"].read_bytes() == original


@pytest.mark.parametrize(
    "mode,expected",
    [("14", ["right", "left", "center", "left"]), ("15", ["left", "right", "center", "left"])],
)
def test_approved_bidi_alignment_only_for_legacy_body(setup_case, monkeypatch, mode, expected):
    from tests.docx.builder import settings_part
    from tests.docx.test_calibration_tables import COMPAT

    body = "".join(
        p("A", f'<w:bidi/><w:jc w:val="{align}"/>', font=BASE)
        for align in ("left", "right", "center")
    ) + p("A", '<w:jc w:val="left"/>', font=BASE)
    opts = setup_case(body)
    opts["source"].write_bytes(
        DocxBuilder(
            body=body + section_properties(),
            settings=settings_part(COMPAT.replace('"14"', f'"{mode}"')),
        ).build()
    )
    real = fp._render
    alignments = []

    def observe(data, *args):
        if data.get("calibrate"):
            alignments.append([row["align"] for row in data["sections"][0]["items"]])
        return real(data, *args)

    monkeypatch.setattr(fp, "_render", observe)
    inspect_template(**opts, calibrate=True)
    trial = inspect_template(**opts, approved_calibration=True)["calibrationTrial"]
    assert alignments == [["left", "right", "center", "left"], expected]
    assert trial.get("visualCalibration", {}).get("mirroredBodyRows", 0) == (
        2 if mode == "14" else 0
    )


def test_textbox_uses_own_line_metrics(setup_case, monkeypatch):
    from types import SimpleNamespace

    from app.docx import layout_worker

    text = p(
        "A",
        '<w:spacing w:line="360" w:lineRule="auto" w:after="240"/><w:contextualSpacing/>',
        font=BASE,
    )
    obj = (
        box(BASE)
        .replace(p("Confidential", font=BASE), text)
        .replace(p("Second"), p("A", font=BASE))
    )
    opts = setup_case(owner(obj).replace(fonts(), fonts(BASE)) + p("A", font=BASE))
    real = fp._render
    heights = []

    def observe(data, *args):
        from copy import deepcopy

        if data.get("calibrate"):
            probe = deepcopy(data)
            face = SimpleNamespace(path=opts["font_dir"] / "font.ttf", index=0)
            assert layout_worker._line_boxes(probe, {(BASE.casefold(), 400, "normal"): face})
            rows = probe["sections"][0]["items"][0]["overlays"][0]["items"]
            assert rows[0]["after"] == 0
            heights.extend(row["up"] + row["down"] for row in rows)
        return real(data, *args)

    monkeypatch.setattr(fp, "_render", observe)
    trial = inspect_template(**opts, approved_calibration=True)["calibrationTrial"]
    assert trial["visualCalibration"]["textboxParagraphs"] == 2
    assert len(heights) == 2 and heights[0] == pytest.approx(1.5 * heights[1]) and heights[1] > 0
