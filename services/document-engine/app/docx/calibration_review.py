"""Compare two local calibration runs with independent, operator-reviewed observations."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field

Digest = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Node = Annotated[str, Field(min_length=1, max_length=512)]
Page = Annotated[int, Field(gt=0)]
Distance = Annotated[float, Field(ge=0)]


class _Record(BaseModel):
    model_config = ConfigDict(
        extra="forbid", strict=True, allow_inf_nan=False, hide_input_in_errors=True
    )


class Point(_Record):
    node: Node
    page: Page
    # Omit for page-only landmarks, including ambiguous text matches.
    line_top_pt: Distance | None = None


class Marker(_Record):
    dx_pt: float
    dy_pt: float
    ink_change_percent: float
    overlaps: bool


class Box(_Record):
    kind: Literal["table", "image"]
    # Signed left, top, right and bottom differences from the reference.
    edges_pt: list[float] = Field(min_length=4, max_length=4)


class Review(_Record):
    """Local sidecar bound to one pair and one scoped font profile. No document text."""

    docx_sha256: Digest
    pdf_sha256: Digest
    profile_sha256: Digest
    font_pack_sha256: Digest
    revision_confirmed: bool
    critical_starts_checked: bool
    all_objects_checked: bool
    content_intact: bool
    points: list[Point]
    markers: dict[Node, Marker]
    boxes: dict[Node, Box]


def assess(first: dict[str, Any], repeat: dict[str, Any], review: Review) -> dict[str, Any]:
    """Return diagnostics only. Neither the PDF nor the review supplies a DOCX fact."""
    trial = first.get("calibrationTrial", {})
    pdf = first.get("independentPdf", {})
    issues: set[str] = set()
    if (
        first.get("docxSha256") != review.docx_sha256
        or pdf.get("sha256") != review.pdf_sha256
        or trial.get("profileSha256") != review.profile_sha256
        or trial.get("fontPackSha256") != review.font_pack_sha256
        or not review.revision_confirmed
    ):
        issues.add("PAIR_OR_PROFILE")
    if first is repeat or first != repeat:
        issues.add("REPEATABILITY")
    pages = pdf.get("pages")
    if (
        trial.get("policyScope") != "PHASE3_V1"
        or trial.get("reason") != "REFERENCE_V1"
        or trial.get("docxEvidence") is not False
        or pdf.get("docxEvidence") is not False
        or "sectionProbe" in trial
        or "markerSpaceProbe" in first
        or trial.get("simulationGeometryMatches") is False
        or trial.get("faceCounts", {}).get("UNAVAILABLE")
    ):
        issues.add("INCOMPLETE_TRIAL")
    if trial.get("unresolvedTocLinks"):
        issues.add("TOC_LINK_REVIEW")
    if trial.get("borderlessTables"):
        # Text positions cannot establish invisible physical edge positions.
        issues.add("BORDERLESS_TABLE_REVIEW")
    if any(row["placement"] != "INSIDE" for row in trial.get("pictureProjections", [])):
        issues.add("PICTURE_PLACEMENT")
    if type(pages) is not int or pages < 1 or pages != trial.get("candidatePages"):
        issues.add("PAGE_COUNT")
    if not review.critical_starts_checked:
        issues.add("CRITICAL_STARTS")
    if (
        not review.all_objects_checked
        or trial.get("objects") != {key: box.kind for key, box in review.boxes.items()}
        or "regularMarkers" not in trial
        or not set(trial["regularMarkers"]).issubset(review.markers)
    ):
        issues.add("OBJECT_REVIEW")
    if not review.content_intact:
        issues.add("CONTENT_REVIEW")

    positions = trial.get("positions", [])
    by_node = {row["nodeId"]: row for row in positions}
    seen: set[str] = set()
    covered: set[int] = set()
    errors: list[Decimal] = []
    thirds: set[int] = set()
    if len(by_node) != len(positions):
        issues.add("DUPLICATE_POSITION")
    for point in review.points:
        if point.node in seen:
            issues.add("DUPLICATE_POINT")
            continue
        seen.add(point.node)
        row = by_node.get(point.node)
        if (
            not row
            or row.get("page") != point.page
            or not isinstance(pages, int)
            or point.page > pages
        ):
            issues.add("POINT_PAGE")
            continue
        covered.add(point.page)
        if point.line_top_pt is not None:
            # Subtract decimal point values before comparing inclusive boundaries.
            top = Decimal(str(row.get("topPt", "NaN")))
            if not top.is_finite():
                issues.add("POSITION")
                continue
            thirds.add((point.page - 1) * 3 // pages)
            errors.append(abs(top - Decimal(str(point.line_top_pt))))
    if len(covered) != pages:
        issues.add("PAGE_COVERAGE")
    if len(errors) < 50 or (isinstance(pages, int) and len(thirds) < min(3, pages)):
        issues.add("TEXT_COVERAGE")
    errors.sort()
    # Exact nearest rank, including cases where 95% is an integer.
    p95 = errors[(95 * len(errors) + 99) // 100 - 1] if errors else None
    if p95 is not None and p95 > 1:
        issues.add("LINE_P95")
    if errors and errors[-1] > 2:
        issues.add("LINE_MAX")
    for node, marker in review.markers.items():
        if node not in seen:
            issues.add("MARKER_ANCHOR")
        if max(abs(marker.dx_pt), abs(marker.dy_pt)) > 0.5:
            issues.add("MARKER_POSITION")
        if abs(marker.ink_change_percent) > 5 or marker.overlaps:
            issues.add("MARKER_INK_OR_OVERLAP")
    for box in review.boxes.values():
        if any(abs(edge) > 1 for edge in box.edges_pt):
            issues.add(box.kind.upper() + "_EDGE")
    return {
        "status": "REVIEW_REQUIRED" if issues else "WITHIN_CALIBRATION_LIMITS",
        "docxEvidence": False,
        "issues": sorted(issues),
        "coveredPages": len(covered),
        "textMeasurements": len(errors),
        "lineP95Pt": float(p95) if p95 is not None else None,
        "lineMaxPt": float(errors[-1]) if errors else None,
    }
