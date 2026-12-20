"""Operator-owned, scoped font experiments. Never load settings from a document."""

from __future__ import annotations

import hashlib
import json
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from app.docx import calibration
from app.docx.calibration_tables import adjust_tables
from app.docx.layout_worker import available_variants, reference_fonts, render_spans
from app.docx.model import ParagraphNode, StructuralModel
from app.docx.reference_layout import Layout, _render, prepare_layout
from app.docx.warnings import WarningCollector

Face = tuple[str, int, str]
Mode = Literal[
    "EXACT", "SUBSTITUTE", "SIMULATE_BOLD", "SIMULATE_ITALIC", "REGULAR_BULLET", "UNAVAILABLE"
]


@dataclass(frozen=True, slots=True)
class Resolution:
    requested: Face
    mode: Mode
    base: Face | None


@dataclass(frozen=True, slots=True)
class FontPolicy:
    organization: str
    standard_version: str
    pack: str
    rules: tuple[Resolution, ...]
    digest: str
    reference_pack: str | None

    def require_approved_rules(self) -> None:
        """Only operator-scoped subsets of the phase 3 calibration exceptions."""
        allowed = {
            Resolution(("times", w, "normal"), "SUBSTITUTE", ("times new roman", w, "normal"))
            for w in (400, 700)
        }
        allowed.update(
            {
                Resolution(
                    ("wingdings", 700, "normal"), "REGULAR_BULLET", ("wingdings", 400, "normal")
                ),
                Resolution(
                    ("simplified arabic", 400, "italic"),
                    "SIMULATE_ITALIC",
                    ("simplified arabic", 400, "normal"),
                ),
            }
        )
        if not set(self.rules) <= allowed:
            raise ValueError("Unsupported phase 3 calibration rule")

    def resolve(self, face: Face, installed: set[Face]) -> Resolution:
        if face in installed:
            return Resolution(face, "EXACT", face)
        for rule in self.rules:
            if rule.requested == face and rule.base in installed:
                return rule
        return Resolution(face, "UNAVAILABLE", None)


def _unique(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise ValueError("Duplicate policy key")
    return obj


def _family(name: Any) -> str:
    if (
        not isinstance(name, str)
        or not 1 <= len(name) <= 128
        or name.strip() != name
        or not name.isprintable()
        or any(c in name for c in "/\\*")
    ):
        raise ValueError("Invalid font family")
    return name.casefold()


def _rule(row: Any) -> Resolution:
    invalid = "Invalid font policy rule"
    keys = {"family", "weight", "style", "mode"}
    if not isinstance(row, dict) or not keys <= row.keys():
        raise ValueError(invalid)
    name = _family(row["family"])
    weight, style = row["weight"], row["style"]
    if type(weight) is not int or weight not in (400, 700) or style not in ("normal", "italic"):
        raise ValueError(invalid)
    face = (name, weight, style)
    if row["mode"] == "SUBSTITUTE" and row.keys() == keys | {"useFamily"}:
        target = _family(row["useFamily"])
        if target != name:
            return Resolution(face, "SUBSTITUTE", (target, weight, style))
    if (
        row.keys() == keys
        and row["mode"] == "REGULAR_BULLET"
        and weight == 700
        and style == "normal"
    ):
        return Resolution(face, "REGULAR_BULLET", (name, 400, "normal"))
    if (
        row.keys() == keys
        and row["mode"] == "SIMULATE_BOLD"
        and weight == 700
        and style == "normal"
    ):
        return Resolution(face, "SIMULATE_BOLD", (name, 400, "normal"))
    if (
        row.keys() == keys
        and row["mode"] == "SIMULATE_ITALIC"
        and weight == 400
        and style == "italic"
    ):
        return Resolution(face, "SIMULATE_ITALIC", (name, 400, "normal"))
    raise ValueError(invalid)


def select_policy(data: bytes, organization: str, standard_version: str, pack: str) -> FontPolicy:
    """Fail closed on ambiguous scopes, pack drift, wildcards and unknown fields."""
    if len(data) > 262144:
        raise ValueError("Font policy too large")
    try:
        root = json.loads(data.decode("utf-8-sig"), object_pairs_hook=_unique)
    except (RecursionError, UnicodeError, json.JSONDecodeError) as exc:
        raise ValueError("Invalid font policy JSON") from exc
    if (
        not isinstance(root, dict)
        or root.keys() != {"version", "profiles"}
        or type(root["version"]) is not int
        or root["version"] != 1
        or not isinstance(root["profiles"], list)
        or not 1 <= len(root["profiles"]) <= 128
    ):
        raise ValueError("Invalid font policy registry")
    policies: dict[tuple[str, str], FontPolicy] = {}
    for item in root["profiles"]:
        if not isinstance(item, dict) or item.keys() - {"referencePackSha256"} != {
            "organizationId",
            "standardVersionId",
            "fontPackSha256",
            "rules",
        }:
            raise ValueError("Invalid font profile")
        scope = (item["organizationId"], item["standardVersionId"])
        if (
            any(
                not isinstance(v, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}", v)
                for v in scope
            )
            or scope in policies
        ):
            raise ValueError("Invalid or duplicate profile scope")
        pin = item["fontPackSha256"]
        if not isinstance(pin, str) or not re.fullmatch("[0-9a-f]{64}", pin):
            raise ValueError("Invalid font pack digest")
        if not isinstance(item["rules"], list) or len(item["rules"]) > 64:
            raise ValueError("Invalid font rule count")
        rules = tuple(_rule(rule) for rule in item["rules"])
        if len({r.requested for r in rules}) != len(rules):
            raise ValueError("Duplicate font face rule")
        digest = hashlib.sha256(
            json.dumps([1, item], sort_keys=True, separators=(",", ":")).encode()
        ).hexdigest()
        reference_pack = item.get("referencePackSha256")
        if "referencePackSha256" in item and (
            not isinstance(reference_pack, str) or not re.fullmatch("[0-9a-f]{64}", reference_pack)
        ):
            raise ValueError("Invalid reference pack digest")
        policies[scope] = FontPolicy(*scope, pin, rules, digest, reference_pack)
    selected = policies.get((organization, standard_version))
    if selected is None or selected.pack != pack:
        raise ValueError("No matching font policy for this organization, standard version and pack")
    return selected


def _key(span: dict[str, Any]) -> Face:
    return span["font"].casefold(), span["weight"], span["style"]


def _face(key: Face) -> dict[str, Any]:
    return {"font": key[0], "weight": key[1], "style": key[2]}


def _same_geometry(a: Layout, b: Layout) -> bool:
    return bool(
        a.pages
        and a.pages == b.pages
        and a.geometry_sha256
        and a.geometry_sha256 == b.geometry_sha256
    )


def _probe_sections(
    data: dict[str, Any],
    nodes: list[ParagraphNode],
    plan: dict[Face, Resolution],
    probe: dict[str, Any],
) -> tuple[dict[str, Any], list[ParagraphNode]]:
    """Only complete sections. Retain every row and token within each section."""
    sections = []
    blocked = []
    for i, section in enumerate(data["sections"], 1):
        if any(plan[_key(s)].base is None for s in render_spans({"sections": [section]})):
            blocked.append(i)
        else:
            sections.append(section)
    probe.update({"blockedSections": blocked, "testedSections": len(sections)})
    subset = {"sections": sections}
    keys = {(_key(s), s["size"]) for s in render_spans(subset)}
    subset["faces"] = [f for f in data["faces"] if (_key(f), f["size"]) in keys]
    # Only remap the temporary worker indices, never the model's locators.
    remap: dict[int, int] = {}
    for section in sections:
        for item in section["items"]:
            rows = (
                [p for cell in item["cells"] for p in cell["items"]] if "cells" in item else [item]
            )
            for row in rows:
                old = row["id"]
                row["id"] = remap.setdefault(old, len(remap))
    return subset, [nodes[i] for i in remap]


def policy_trial(
    model: StructuralModel,
    warnings: WarningCollector,
    folder: Path,
    policy: FontPolicy,
    strict: Layout,
    reference: Layout,
    *,
    names: bool,
    calibrate: bool = False,
    probe_marker_space: bool = False,
    table_margins: dict[str, int] | None = None,
    legacy_bidi: bool = False,
) -> dict[str, Any]:
    """Render a separate payload. Measurements cannot enter cached document facts."""
    if probe_marker_space and not calibrate:
        raise ValueError("Marker spacing requires a calibration trial")
    reservations: list[dict[str, Any]] = []
    installed = available_variants(reference_fonts(folder))
    plan: dict[Face, Resolution] = {}
    raw: Layout | None = None
    control: Layout | None = None
    probe: dict[str, Any] = {}
    positions: list[dict[str, Any]] = []
    regular_markers: list[str] = []
    adjusted: list[str] = []
    visual: dict[str, int] = {}

    def render(data: dict[str, Any], nodes: list[ParagraphNode]) -> Layout:
        for face in data["faces"]:
            key = _key(face)
            plan[key] = policy.resolve(key, installed)
        spans = list(render_spans(data))
        # Never relax the physical face for body text, a cell or an overlay.
        # If the requested face is shared with any other use, block the face.
        permitted = {
            id(row["label"]): nodes[row["id"]].locator.node_id
            for section in data["sections"]
            for row in section["items"]
            if calibrate
            and row.get("label")
            and (numbering := nodes[row["id"]].numbering) is not None
            and numbering.number_format == "bullet"
            and row["label"]["value"] == "\uf0d8"
        }
        for span in spans:
            key = _key(span)
            if plan[key].mode == "REGULAR_BULLET":
                if id(span) not in permitted:
                    plan[key] = Resolution(key, "UNAVAILABLE", None)
                else:
                    regular_markers.append(permitted[id(span)])
            # Private-use codes have no portable meaning across font families.
            if plan[key].mode == "SUBSTITUTE" and any(
                unicodedata.category(c) == "Co" for c in span["value"]
            ):
                plan[key] = Resolution(key, "UNAVAILABLE", None)
        if probe_marker_space:
            unresolved = [s for s in spans if plan[_key(s)].base is None]
            if not unresolved or not calibration.reserve_markers(
                data, nodes, unresolved, reservations
            ):
                return Layout("MARKER_PROBE_INELIGIBLE")
            return run(data, nodes)
        if any(rule.base is None for rule in plan.values()):
            subset, selected = _probe_sections(data, nodes, plan, probe)
            if selected and subset["faces"]:
                partial = run(subset, selected)
                probe["reason"] = partial.reason
            return Layout("LAYOUT_FONT_UNAVAILABLE")
        if not calibrate and all(rule.mode == "EXACT" for rule in plan.values()):
            return strict
        return run(data, nodes)

    def run(data: dict[str, Any], nodes: list[ParagraphNode]) -> Layout:
        nonlocal raw, control
        effects = []
        spans = list(render_spans(data))
        for span in spans:
            rule = plan[_key(span)]
            if rule.base and rule.mode != "EXACT":
                span.update(_face(rule.base))
                if rule.mode.startswith("SIMULATE_"):
                    effects.append((span, rule.mode.removeprefix("SIMULATE_")))
        # Rebuild the physical calibration set after several faces collapse to one.
        faces = {}
        for face in data["faces"]:
            base = plan[_key(face)].base
            if base:
                faces[base, face["size"]] = {**_face(base), "size": face["size"]}
        data["faces"] = list(faces.values())
        if calibrate:
            calibration.annotate(data, nodes, model)
            visual.update(calibration.visual_rows(data, nodes, legacy_bidi=legacy_bidi))
            if table_margins:
                adjusted.extend(adjust_tables(data, nodes, model, table_margins))
        if effects:
            control = _render(data, nodes, folder)
            if not control.pages:
                return control
            for span, effect in effects:
                span["effect"] = effect
        raw = _render(data, nodes, folder)
        if not raw.pages:
            return raw
        if control and not _same_geometry(control, raw):
            return Layout("LAYOUT_SIMULATION_GEOMETRY_CHANGED")
        if calibrate:
            positions.extend(calibration.geometry(nodes, raw, partial=bool(probe)))
        return raw

    measured = prepare_layout(
        calibration.trial_model(model) if calibrate else model, warnings, render
    )
    counts = Counter(r.mode for r in plan.values())
    report: dict[str, Any] = {
        "organizationId": policy.organization,
        "standardVersionId": policy.standard_version,
        "profileSha256": policy.digest,
        "fontPackSha256": policy.pack,
        "faceCounts": dict(sorted(counts.items())),
        "simulationGeometryMatches": _same_geometry(control, raw)
        if control and raw and raw.pages
        else None,
        "candidatePages": measured.pages,
        "reason": measured.reason,
        "docxEvidence": False,
    }
    if probe_marker_space:
        # No glyph was tested. This is a conditional flow model only.
        report.update(
            {
                "profile": "TAB_MARKER_SPACE_V3",
                "conditionalPages": measured.pages,
                "candidatePages": None,
                "glyphsVerified": False,
                "reason": "CONDITIONAL_ON_MARKER_FIT" if measured.pages else measured.reason,
                "reservations": reservations if measured.pages else [],
                "positions": positions if measured.pages else [],
            }
        )
        return report
    if probe:
        probe["simulationGeometryMatches"] = report.pop("simulationGeometryMatches")
        report["sectionProbe"] = probe
    if calibrate:
        if visual:
            report["visualCalibration"] = visual
        if table_margins is not None:
            report["adjustedTables"] = adjusted
            unruled = {t.locator.node_id for t in model.tables if t.outer_rules == (None, None)}
            plain = [node for node in adjusted if node in unruled]
            if plain:
                report["borderlessTables"] = plain
        report.update(
            {
                "positions": positions,
                "profile": "LINE_BOX_TRIAL_V6"
                if "borderlessTables" in report
                else "LINE_BOX_TRIAL_V5"
                if adjusted
                else "LINE_BOX_TRIAL_V4",
                "regularMarkers": regular_markers,
            }
        )
        return report
    report["referencePackSha256"] = policy.reference_pack
    report["referenceCheck"] = (
        "INDETERMINATE"
        if not measured.pages or not reference.pages
        else "MATCH"
        if _same_geometry(measured, reference)
        else "DIFFERENT"
    )
    # Only the independently rendered exact profile can confirm the count.
    report["confirmedPages"] = reference.pages if report["referenceCheck"] == "MATCH" else None
    if names:
        report["faces"] = [
            {"requested": _face(key), "mode": r.mode, "physical": _face(r.base) if r.base else None}
            for key, r in sorted(plan.items())
        ]
    return report
