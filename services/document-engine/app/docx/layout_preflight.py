"""Read-only, local template diagnostics. Neither a rule nor a PDF-to-DOCX bridge."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path
from typing import Any

from app.docx.analyzer import verify_source_integrity
from app.docx.calibration_images import picture_offsets, project_pictures
from app.docx.calibration_review import Review, assess
from app.docx.calibration_tables import mode14, table_insets
from app.docx.document import ReadResult, read_document
from app.docx.font_policy import policy_trial, select_policy
from app.docx.iug_citations import citation_profile
from app.docx.iug_review import review_citations
from app.docx.layout_worker import available_variants, reference_fonts
from app.docx.limits import AnalyzerLimits
from app.docx.model import StructuralModel
from app.docx.nodes import Story
from app.docx.package import DocxPackage
from app.docx.reference_layout import layout_features, marker_face, measure_layout, variant
from app.docx.warnings import WarningCollector
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits


def _toc_targets(doc: ReadResult) -> dict[str, set[str]]:
    """Match local TOC links to their own split PAGEREF instructions only."""
    q = doc.context.namespaces.qn
    elements = doc.context.elements or {}
    targets: dict[str, set[str]] = {}
    for paragraph in doc.model.paragraphs_in(Story.MAIN_DOCUMENT):
        key = paragraph.locator.node_id
        if not (paragraph.in_toc and paragraph.revision.visible_in_final and key in elements):
            continue
        for link in elements[key][1].findall(q("w:hyperlink")):
            anchor = link.get(q("w:anchor"), "")
            if not anchor.startswith("_Toc") or q("r:id") in link.attrib:
                continue
            code = "".join(t.text or "" for t in link.iter(q("w:instrText"))).split(None, 2)
            if len(code) >= 2 and code[0].upper() == "PAGEREF" and code[1] == anchor:
                targets.setdefault(key, set()).add(anchor)
    return targets


def _fonts(model: StructuralModel, names: bool, trial: Path | None = None) -> dict[str, Any]:
    fonts = reference_fonts(trial)
    installed = available_variants(fonts)
    if trial:
        loaded = {Path(f.path).resolve() for f in fonts.fonts() if f.path}
        if loaded != {f.resolve() for f in trial.iterdir()} or len(installed) != len(
            list(fonts.fonts())
        ):
            raise ValueError("Unreadable or ambiguous font faces")
    missing: set[tuple[str, int, str]] = set()
    unresolved = 0
    for para in model.paragraphs:
        if not para.revision.visible_in_final:
            continue
        if para.numbering:
            face = marker_face(para)
            if not face:
                unresolved += 1
            elif (face["font"].casefold(), face["weight"], face["style"]) not in installed:
                missing.add((face["font"], face["weight"], face["style"]))
        for run in para.runs:
            if not run.visible:
                continue
            start = 0
            offsets = {offset for offset, _ in run.breaks}
            for seg in run.segments:
                stop = start + seg.length
                rendered = any(k not in offsets for k in range(start, stop))
                start = stop
                if not rendered:
                    continue
                family = seg.font_family
                if not family or len(family) > 128 or not seg.font_size_points:
                    unresolved += 1
                    continue
                weight, style = variant(run, seg.slot)
                if (family.casefold(), weight, style) not in installed:
                    missing.add((family, weight, style))
    result: dict[str, Any] = {"missingFaceCount": len(missing), "unresolvedSegments": unresolved}
    # Font metadata can itself contain private strings. Opt in locally only.
    if names:
        result["missingFaces"] = [
            {"family": family, "weight": weight, "style": style}
            for family, weight, style in sorted(missing)[:64]
        ]
    return result


def _read(path: Path, limit: int) -> bytes:
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError("Input exceeds preflight limit")
    return data


def font_pack_digest(folder: Path) -> str:
    """An operator-supplied flat directory of trusted fonts, outside the package."""
    if folder.is_symlink() or not folder.is_dir():
        raise ValueError("A local font directory is required")
    files: list[tuple[str, str]] = []
    total = 0
    for f in folder.iterdir():
        if (
            len(files) >= 64
            or f.is_symlink()
            or not f.is_file()
            or f.suffix.lower() not in {".ttf", ".otf", ".ttc"}
        ):
            raise ValueError("Unsupported font pack entry")
        data = _read(f, 32 * 1024**2)
        total += len(data)
        if not data or total > 128 * 1024**2:
            raise ValueError("Invalid font pack size")
        files.append((f.name, hashlib.sha256(data).hexdigest()))
    if not files:
        raise ValueError("Empty font pack")
    return hashlib.sha256(json.dumps(sorted(files), separators=(",", ":")).encode()).hexdigest()


def _tables(model: StructuralModel) -> list[dict[str, Any]]:
    """Compare preferred widths with the body. Do not infer final Word positions."""
    sections = {
        p.locator.node_id: p.section_index for p in model.paragraphs_in(Story.MAIN_DOCUMENT)
    }
    result = []
    for i, t in enumerate(model.tables, 1):
        record: dict[str, Any] = {"index": i, "basis": "UNKNOWN"}
        result.append(record)
        indices = {sections.get(k) for row in t.rows for c in row.cells for k in c.paragraph_ids}
        if len(indices) != 1 or t.depth or t.floating:
            continue
        index = indices.pop()
        if index is None or not 0 <= index < len(model.sections):
            continue
        s = model.sections[index].page_setup
        if (
            not s.width_twips
            or s.margin_left_twips is None
            or s.margin_right_twips is None
            or min(s.margin_left_twips, s.margin_right_twips) < 0
            or s.gutter_twips
            or s.column_count not in (None, 1)
        ):
            continue
        body = s.width_twips - s.margin_left_twips - s.margin_right_twips
        if not 0 < body <= 40000:
            continue
        w = t.width_twips
        if t.width_type == "pct" and w and 0 < w <= 5000:
            basis, width = "PERCENT", body * w / 5000
        elif t.width_type == "dxa" and w and 0 < w <= 40000:
            basis, width = "DECLARED", float(w)
        elif (
            t.width_type == "auto"
            and t.grid
            and len(t.grid) == t.column_count
            and all(0 < n <= 40000 for n in t.grid)
        ):
            basis, width = "GRID_HINT", float(sum(t.grid))
        else:
            continue
        record.update(
            basis=basis,
            bodyPoints=body / 20,
            widthPoints=width / 20,
            excessPoints=round(max(width - body, 0) / 20, 5),
        )
    return result


def inspect_template(
    source: Path,
    preview: Path | None = None,
    *,
    citation: dict[str, Any] | None = None,
    names: bool = False,
    font_dir: Path | None = None,
    expected_font_digest: str | None = None,
    font_policies: Path | None = None,
    reference_font_dir: Path | None = None,
    organization_id: str | None = None,
    standard_version_id: str | None = None,
    calibrate: bool = False,
    approved_calibration: bool = False,
    probe_marker_space: bool = False,
) -> dict[str, Any]:
    if approved_calibration:
        if probe_marker_space:
            raise ValueError("Approved calibration cannot reserve missing markers")
        calibrate = True
    if probe_marker_space and not calibrate:
        raise ValueError("Marker spacing requires calibration")
    if calibrate and not font_policies:
        raise ValueError("Calibration requires a pinned policy")
    if reference_font_dir is not None and not font_policies:
        raise ValueError("A reference pack requires a pinned policy")
    scope = (font_policies, organization_id, standard_version_id)
    if any(v is not None for v in scope) and (not all(scope) or font_dir is None):
        raise ValueError("A font policy requires a directory, organization and standard version")
    limits = AnalyzerLimits.default()
    warnings = WarningCollector(limits)
    data = _read(source, limits.max_part_bytes)
    digest = hashlib.sha256(data).hexdigest()
    package = DocxPackage.open(io.BytesIO(data), limits, warnings)
    try:
        result_doc = read_document(
            package,
            limits,
            warnings,
            index_elements=approved_calibration
            or bool(
                citation
                and (
                    citation.get("citationSystem") == "FOOTNOTES"
                    or citation.get("expectedStyle") == "CHICAGO"
                )
            ),
        )
        model = result_doc.model
        legacy_bidi = False
        margins = None
        offsets = picture_offsets(result_doc) if approved_calibration else {}
        unresolved: list[str] = []
        if approved_calibration:
            ns = result_doc.context.namespaces
            legacy_bidi = mode14(package, ns)
            targets = _toc_targets(result_doc)
            root = package.parse_part(package.main_document_part()) if targets else None
            if root is not None:
                bookmark_names = {
                    b.get(ns.qn("w:name"), "") for b in root.iter(ns.qn("w:bookmarkStart"))
                }
                unresolved = [k for k, anchors in targets.items() if anchors - bookmark_names]
            margins = table_insets(package, ns, model, legacy=legacy_bidi, root=root)
            del root, targets
        review = review_citations(data, result_doc, citation) if citation else None
        del result_doc
    finally:
        package.close()
    layout = measure_layout(model, warnings)
    result: dict[str, Any] = {
        "docxSha256": digest,
        "referencePageCount": layout.pages,
        "reason": layout.reason,
        "fontInventory": _fonts(model, names),
        "features": layout_features(model),
        "tableWidths": _tables(model),
        "warnings": sorted({str(w.code) for w in warnings.all()}),
    }
    if review is not None:
        result["citationReview"] = review
    if expected_font_digest is not None and font_dir is None:
        raise ValueError("Font digest requires a candidate pack")
    if font_dir is not None:
        pack = font_pack_digest(font_dir)
        if expected_font_digest is not None and expected_font_digest != pack:
            raise ValueError("Font pack digest mismatch")
        policy = (
            select_policy(_read(font_policies, 262144), organization_id, standard_version_id, pack)
            if font_policies and organization_id and standard_version_id
            else None
        )
        inventory = _fonts(model, names, font_dir)
        trial = measure_layout(model, warnings, trial_fonts=font_dir.resolve())
        if policy:
            if approved_calibration:
                policy.require_approved_rules()
            reference = layout
            if reference_font_dir is not None:
                if policy.reference_pack != font_pack_digest(reference_font_dir):
                    raise ValueError("Reference font pack digest mismatch")
                _fonts(model, False, reference_font_dir)
                reference = measure_layout(
                    model, warnings, trial_fonts=reference_font_dir.resolve()
                )
            elif policy.reference_pack is not None:
                raise ValueError("This policy requires its pinned reference font directory")
            result["fontPolicyTrial"] = policy_trial(
                model, warnings, font_dir.resolve(), policy, trial, reference, names=names
            )
            if calibrate:
                result["calibrationTrial"] = policy_trial(
                    model,
                    warnings,
                    font_dir.resolve(),
                    policy,
                    trial,
                    reference,
                    names=False,
                    calibrate=True,
                    table_margins=margins,
                    legacy_bidi=legacy_bidi,
                )
            if approved_calibration:
                result["calibrationTrial"].update(
                    policyScope="PHASE3_V1",
                    objects={
                        **{t.locator.node_id: "table" for t in model.tables},
                        **{d.locator.node_id: "image" for d in model.drawings if d.relationship_id},
                    },
                )
                if unresolved:
                    result["calibrationTrial"]["unresolvedTocLinks"] = {
                        "paragraphCount": len(unresolved),
                        "sampleNodeIds": unresolved[:32],
                    }
                project_pictures(model, offsets, result["calibrationTrial"])
            if probe_marker_space:
                result["markerSpaceProbe"] = policy_trial(
                    model,
                    warnings,
                    font_dir.resolve(),
                    policy,
                    trial,
                    reference,
                    names=False,
                    calibrate=True,
                    probe_marker_space=True,
                )
            if reference_font_dir is not None and policy.reference_pack != font_pack_digest(
                reference_font_dir
            ):
                raise ValueError("Reference font pack changed during measurement")
        if font_pack_digest(font_dir) != pack:
            raise ValueError("Font pack changed during measurement")
        result["fontTrial"] = {
            "sha256": pack,
            "fontInventory": inventory,
            "pages": trial.pages,
            "reason": trial.reason,
            "docxEvidence": False,
        }
    if preview is not None:
        # The PDF may be unrelated, outdated, or rendered with fallback fonts.
        # Analyze it separately. Its count must never enter a DOCX fact set.
        pdf = _read(preview, PdfLimits.default().max_bytes)
        sha = hashlib.sha256(pdf).hexdigest()
        artifact = run_isolated(pdf, expected_sha256=sha, document_id="preview")
        count = next(
            int(f["value"]["number"])
            for f in artifact["factSet"]["facts"]
            if f["scope"].get("property") == "pageCount"
        )
        result["independentPdf"] = {"sha256": sha, "pages": count, "docxEvidence": False}
    verify_source_integrity(_read(source, limits.max_part_bytes), digest)
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--preview", type=Path, help="Separate PDF, never proof of DOCX pagination")
    parser.add_argument(
        "--review", type=Path, help="Check independent observations against two approved runs"
    )
    parser.add_argument(
        "--iug-citation",
        nargs=3,
        metavar=("FACULTY", "PROGRAM", "LANGUAGE"),
        help="Review citations separately from measurements (Arabic faculty, program, ar/en)",
    )
    parser.add_argument("--font-names", action="store_true", help="Include up to 64 missing faces")
    parser.add_argument(
        "--font-dir", type=Path, help="Local trusted candidate fonts for a separate trial"
    )
    parser.add_argument("--font-sha256", help="Require the trial pack to match this digest")
    parser.add_argument(
        "--font-policies", type=Path, help="Trusted JSON registry for isolated font trials"
    )
    parser.add_argument("--organization-id", help="Exact organization scope")
    parser.add_argument("--standard-version-id", help="Exact standard version scope")
    parser.add_argument("--reference-font-dir", type=Path, help="Pinned exact faces for comparison")
    parser.add_argument(
        "--calibrate",
        action="store_true",
        help="Report experimental paragraph positions separately from evidence",
    )
    parser.add_argument(
        "--approved-calibration",
        action="store_true",
        help="Calibrate using only approved phase 3 font rules in the pinned profile",
    )
    parser.add_argument(
        "--probe-marker-space",
        action="store_true",
        help="Test flow conditional on private bullet fit without rendering the missing glyph",
    )
    parser.add_argument(
        "--chicago-system",
        choices=("notes-bibliography", "author-date"),
        help="Focus the Chicago example review without assigning a program policy",
    )
    args = parser.parse_args()
    if args.review and not (args.approved_calibration and args.preview):
        parser.error("--review requires --approved-calibration and --preview")

    profile = citation_profile(*args.iug_citation) if args.iug_citation else None

    if args.chicago_system:
        if not profile or profile.get("expectedStyle") != "CHICAGO":
            parser.error("--chicago-system requires a listed Chicago program and template")
        profile["chicagoReviewSystem"] = args.chicago_system

    def run() -> dict[str, Any]:
        return inspect_template(
            args.source,
            args.preview,
            citation=profile,
            names=args.font_names,
            calibrate=args.calibrate,
            approved_calibration=args.approved_calibration,
            probe_marker_space=args.probe_marker_space,
            font_dir=args.font_dir,
            expected_font_digest=args.font_sha256,
            font_policies=args.font_policies,
            reference_font_dir=args.reference_font_dir,
            organization_id=args.organization_id,
            standard_version_id=args.standard_version_id,
        )

    result = run()
    if args.review:
        review = Review.model_validate_json(_read(args.review, 4 * 1024 * 1024))
        result["calibrationReview"] = assess(result, run(), review)
    if profile:
        result["citationProfile"] = profile
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
