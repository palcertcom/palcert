"""Synthetic independent observations with no font files or template data."""

import json
import sys
from copy import deepcopy

import pytest
from pydantic import ValidationError

from app.docx import layout_preflight as cli
from app.docx.calibration_review import Review, assess


@pytest.fixture
def sample():
    run = {
        "docxSha256": "a" * 64,
        "independentPdf": {"sha256": "b" * 64, "pages": 3, "docxEvidence": False},
        "calibrationTrial": {
            "policyScope": "PHASE3_V1",
            "reason": "REFERENCE_V1",
            "docxEvidence": False,
            "candidatePages": 3,
            "profileSha256": "c" * 64,
            "fontPackSha256": "d" * 64,
            "regularMarkers": ["0"],
            "objects": {"image-1": "image"},
            "positions": [
                {"nodeId": str(i), "page": 1 + i // 20, "topPt": 100.1 + i % 20} for i in range(60)
            ],
        },
    }
    review = {
        "docx_sha256": "a" * 64,
        "pdf_sha256": "b" * 64,
        "profile_sha256": "c" * 64,
        "font_pack_sha256": "d" * 64,
        "revision_confirmed": True,
        "critical_starts_checked": True,
        "all_objects_checked": True,
        "content_intact": True,
        "points": [
            {
                "node": str(i),
                "page": 1 + i // 20,
                "line_top_pt": (102.1 if i < 3 else 99.1) + i % 20,
            }
            for i in range(60)
        ],
        "boxes": {"image-1": {"kind": "image", "edges_pt": [0, 1, -1, 0]}},
        "markers": {
            "0": {"dx_pt": -0.5, "dy_pt": 0.5, "ink_change_percent": -5, "overlaps": False}
        },
    }
    return run, review


def check(sample):
    run, review = sample
    result = assess(run, deepcopy(run), Review.model_validate(review))
    assert result["docxEvidence"] is False
    return result


def test_inclusive_limits_and_exact_nearest_rank(sample):
    result = check(sample)
    assert result["status"] == "WITHIN_CALIBRATION_LIMITS"
    assert result["lineP95Pt"] == 1 and result["lineMaxPt"] == 2
    assert not result["issues"]
    sample[1]["points"][3]["line_top_pt"] = 102.09999
    assert check(sample)["issues"] == ["LINE_P95"]
    sample[1]["points"][0]["line_top_pt"] = 98.09999
    assert check(sample)["issues"] == ["LINE_MAX", "LINE_P95"]


@pytest.mark.parametrize(
    ("key", "value", "issue"),
    [
        ("revision_confirmed", False, "PAIR_OR_PROFILE"),
        ("docx_sha256", "f" * 64, "PAIR_OR_PROFILE"),
        ("pdf_sha256", "f" * 64, "PAIR_OR_PROFILE"),
        ("profile_sha256", "f" * 64, "PAIR_OR_PROFILE"),
        ("font_pack_sha256", "f" * 64, "PAIR_OR_PROFILE"),
        ("content_intact", False, "CONTENT_REVIEW"),
        ("critical_starts_checked", False, "CRITICAL_STARTS"),
        ("all_objects_checked", False, "OBJECT_REVIEW"),
        ("markers", {}, "OBJECT_REVIEW"),
        ("points", [], "PAGE_COVERAGE"),
    ],
)
def test_missing_or_wrong_evidence(sample, key, value, issue):
    sample[1][key] = value
    assert issue in check(sample)["issues"]


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("candidatePages", None),
        ("candidatePages", 4),
        ("sectionProbe", {}),
        ("policyScope", "TRIAL"),
        ("reason", "LAYOUT_FONT_UNAVAILABLE"),
        ("docxEvidence", True),
        ("simulationGeometryMatches", False),
        ("faceCounts", {"UNAVAILABLE": 1}),
        ("regularMarkers", ["0", "1"]),
        ("regularMarkers", ["1"]),
        ("objects", {"image-2": "image"}),
        ("objects", {"image-1": "table"}),
    ],
)
def test_partial_trials_cannot_pass(sample, key, value):
    sample[0]["calibrationTrial"][key] = value
    assert check(sample)["status"] == "REVIEW_REQUIRED"


def test_repeats_and_uniqueness(sample):
    run, review = sample
    ref = Review.model_validate(review)
    assert "REPEATABILITY" in assess(run, run, ref)["issues"]
    assert "REPEATABILITY" in assess(run, {}, ref)["issues"]
    review["points"][0]["page"] = 2
    review["points"][1]["node"] = "unknown"
    review["points"].append(review["points"][2])
    run["calibrationTrial"]["positions"].append(run["calibrationTrial"]["positions"][3])
    run["calibrationTrial"]["positions"][4]["topPt"] = float("nan")
    assert {"POINT_PAGE", "DUPLICATE_POINT", "DUPLICATE_POSITION", "POSITION"} <= set(
        check(sample)["issues"]
    )


def test_insufficient_coverage_and_marker_without_anchor(sample):
    points = sample[1]["points"]
    del points[49:]
    assert "TEXT_COVERAGE" in check(sample)["issues"]
    points.pop(0)
    assert "MARKER_ANCHOR" in check(sample)["issues"]
    for point in points[39:]:
        point["line_top_pt"] = None
    assert check(sample)["textMeasurements"] == 39


@pytest.mark.parametrize(
    ("key", "value", "issue"),
    [
        ("dx_pt", -0.50001, "MARKER_POSITION"),
        ("dy_pt", 0.50001, "MARKER_POSITION"),
        ("ink_change_percent", -5.001, "MARKER_INK_OR_OVERLAP"),
        ("overlaps", True, "MARKER_INK_OR_OVERLAP"),
    ],
)
def test_marker_regressions(sample, key, value, issue):
    sample[1]["markers"]["0"][key] = value
    assert issue in check(sample)["issues"]


@pytest.mark.parametrize("kind", ["image", "table"])
def test_edge_regressions(sample, kind):
    box = sample[1]["boxes"]["image-1"]
    box["kind"] = kind
    box["edges_pt"][2] = -1.001
    assert kind.upper() + "_EDGE" in check(sample)["issues"]


@pytest.mark.parametrize("invalid", [float("nan"), float("inf"), True, "12", -1])
def test_strict_input(sample, invalid):
    sample[1]["points"][0]["line_top_pt"] = invalid
    with pytest.raises(ValidationError):
        check(sample)


def test_local_review_requires_paired_rerun(sample, tmp_path, monkeypatch, capsys):
    path = tmp_path / "review.json"
    path.write_text(json.dumps(sample[1]))
    args = ["preflight", "test.docx", "--review", str(path)]
    monkeypatch.setattr(sys, "argv", args)
    with pytest.raises(SystemExit):
        cli.main()
    args.extend(["--preview", "test.pdf", "--approved-calibration"])
    calls = []

    def inspect(*args, **kwargs):
        calls.append(kwargs["approved_calibration"])
        return deepcopy(sample[0])

    monkeypatch.setattr(cli, "inspect_template", inspect)
    cli.main()
    assert calls == [True, True]
    assert json.loads(capsys.readouterr().out)["calibrationReview"] == check(sample)


@pytest.mark.parametrize("placement", ["OFF_PAGE", "PARTIAL"])
def test_supplied_edges_do_not_override_off_sheet_projection(sample, placement):
    trial = sample[0]["calibrationTrial"]
    trial["pictureProjections"] = [{"nodeId": "image-1", "placement": placement}]
    assert check(sample)["issues"] == ["PICTURE_PLACEMENT"]
    trial["pictureProjections"][0]["placement"] = "INSIDE"
    assert check(sample)["issues"] == []


def test_unruled_grid_still_needs_review_despite_supplied_edges(sample):
    sample[0]["calibrationTrial"]["borderlessTables"] = ["grid"]
    sample[0]["calibrationTrial"]["objects"]["grid"] = "table"
    sample[1]["boxes"]["grid"] = {"kind": "table", "edges_pt": [0, 0, 0, 0]}
    assert check(sample)["issues"] == ["BORDERLESS_TABLE_REVIEW"]


def test_unresolved_toc_links_block_even_when_geometry_matches(sample):
    sample[0]["calibrationTrial"]["unresolvedTocLinks"] = {
        "paragraphCount": 1,
        "sampleNodeIds": ["main/body/p:2"],
    }
    assert check(sample)["issues"] == ["TOC_LINK_REVIEW"]
