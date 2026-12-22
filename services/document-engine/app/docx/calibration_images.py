"""Project supported floating picture rectangles without modifying body flow."""

from typing import Any

from app.docx.anchors import Anchor, anchor_geometry
from app.docx.document import ReadResult
from app.docx.model import StructuralModel


def picture_offsets(doc: ReadResult) -> dict[str, Anchor]:
    elements = doc.context.elements or {}
    offsets = {}
    for drawing in doc.model.drawings:
        key = drawing.locator.node_id
        path = drawing.locator.path
        if (
            not drawing.no_wrap
            or not drawing.relationship_id
            or key not in elements
            or len(path) != 5
            or path[:2] != ("main", "body")
            or not path[2].startswith("p:")
        ):
            continue
        geometry = anchor_geometry(elements[key][1], doc.context.namespaces, allow_picture=True)
        if geometry and geometry.wrap == "none" and geometry.insets is None:
            offsets[key] = geometry
    return offsets


def project_pictures(
    model: StructuralModel, offsets: dict[str, Anchor], trial: dict[str, Any]
) -> None:
    """Keep repeated uses of one relationship distinct. These are not PDF observations."""
    if not offsets or not trial.get("candidatePages") or "sectionProbe" in trial:
        return
    positions = {row["nodeId"]: row for row in trial["positions"]}
    projections = []
    for drawing in model.drawings:
        key = drawing.locator.node_id
        offset = offsets.get(key)
        row = positions.get("/".join(drawing.locator.path[:-2]))
        width, height = drawing.width_emu, drawing.height_emu
        if (
            not offset
            or not row
            or row["page"] != row["endPage"]
            or not 1 <= row["section"] <= len(model.sections)
            or not width
            or not height
            or not (0 < width <= 25_400_000 and 0 < height <= 25_400_000)
        ):
            continue
        sheet = model.sections[row["section"] - 1].page_setup
        if (
            sheet.column_count not in (None, 1)
            or sheet.gutter_twips not in (None, 0)
            or not sheet.width_twips
            or not sheet.height_twips
            or sheet.margin_left_twips is None
        ):
            continue
        left = sheet.margin_left_twips / 20 + offset.x / 12700
        top = row["topPt"] + offset.y / 12700
        right, bottom = left + width / 12700, top + height / 12700
        w, h = sheet.width_twips / 20, sheet.height_twips / 20
        placement = "INSIDE"
        if right <= 0 or bottom <= 0 or left >= w or top >= h:
            placement = "OFF_PAGE"
        elif left < 0 or top < 0 or right > w or bottom > h:
            placement = "PARTIAL"
        projections.append(
            {
                "nodeId": key,
                "page": row["page"],
                "placement": placement,
                "boundsPt": [round(v, 4) for v in (left, top, right, bottom)],
            }
        )
    if projections:
        trial["pictureProjections"] = projections
