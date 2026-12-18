"""Read-only, local template diagnostics. Neither a rule nor a PDF-to-DOCX bridge."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path
from typing import Any

from app.docx.analyzer import verify_source_integrity
from app.docx.document import read_document
from app.docx.layout_worker import available_variants, reference_fonts
from app.docx.limits import AnalyzerLimits
from app.docx.model import StructuralModel
from app.docx.package import DocxPackage
from app.docx.reference_layout import layout_features, measure_layout, variant
from app.docx.warnings import WarningCollector
from app.pdf.isolation import run_isolated
from app.pdf.limits import PdfLimits


def _fonts(model: StructuralModel, names: bool) -> dict[str, Any]:
    installed = available_variants(reference_fonts())
    missing: set[tuple[str, int, str]] = set()
    unresolved = 0
    for para in model.paragraphs:
        if not para.revision.visible_in_final:
            continue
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


def inspect_template(
    source: Path, preview: Path | None = None, *, names: bool = False
) -> dict[str, Any]:
    limits = AnalyzerLimits.default()
    warnings = WarningCollector(limits)
    data = _read(source, limits.max_part_bytes)
    digest = hashlib.sha256(data).hexdigest()
    package = DocxPackage.open(io.BytesIO(data), limits, warnings)
    try:
        model = read_document(package, limits, warnings).model
    finally:
        package.close()
    layout = measure_layout(model, warnings)
    result: dict[str, Any] = {
        "docxSha256": digest,
        "referencePageCount": layout.pages,
        "reason": layout.reason,
        "fontInventory": _fonts(model, names),
        "features": layout_features(model),
        "warnings": sorted({str(w.code) for w in warnings.all()}),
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
    parser.add_argument("--font-names", action="store_true", help="Include up to 64 missing faces")
    args = parser.parse_args()
    print(
        json.dumps(
            inspect_template(args.source, args.preview, names=args.font_names), sort_keys=True
        )
    )


if __name__ == "__main__":
    main()
