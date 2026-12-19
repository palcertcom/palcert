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
