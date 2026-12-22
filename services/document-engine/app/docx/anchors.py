"""Bounded DrawingML geometry in the selected compatibility branch."""

from __future__ import annotations

from dataclasses import dataclass
from xml.etree.ElementTree import Element

from app.docx.namespaces import Namespaces, local_name
from app.docx.units import parse_int


@dataclass(frozen=True, slots=True)
class Anchor:
    """Offsets are relative to the text column and anchor paragraph, in EMU."""

    x: int
    y: int
    wrap: str
    distances: tuple[int, int, int, int]
    insets: tuple[int, int, int, int] | None = None


def anchor_geometry(
    drawing: Element, ns: Namespaces, *, allow_picture: bool = False
) -> Anchor | None:
    """Never infer geometry from a VML fallback, a group or an unknown transform."""
    if len(drawing) != 1 or drawing[0].tag != ns.qn("wp:anchor"):
        return None
    item = drawing[0]
    if item.get("simplePos", "0") not in ("0", "false") or item.get("hidden", "0") not in (
        "0",
        "false",
    ):
        return None
    if len(item.findall(ns.qn("wp:effectExtent"))) > 1 or any(
        local_name(c.tag) in ("wgp", "grpSp")
        # A zero percentage is the fixed-size placeholder emitted by Word.
        or (
            local_name(c.tag) in ("sizeRelH", "sizeRelV")
            and (
                len(c) != 1
                or local_name(c[0].tag)
                != ("pctWidth" if local_name(c.tag) == "sizeRelH" else "pctHeight")
                or parse_int(c[0].text) != 0
            )
        )
        or (
            local_name(c.tag) == "xfrm"
            and any(c.get(k, "0") not in ("0", "false") for k in ("rot", "flipH", "flipV"))
        )
        for c in item.iter()
    ):
        return None
    coordinates = []
    for tag, origin in (("wp:positionH", "column"), ("wp:positionV", "paragraph")):
        axis = item.findall(ns.qn(tag))
        if (
            len(axis) != 1
            or axis[0].get("relativeFrom") != origin
            or len(axis[0]) != 1
            or axis[0][0].tag != ns.qn("wp:posOffset")
        ):
            return None
        value = parse_int(axis[0][0].text)
        if value is None or abs(value) > 25_400_000:
            return None
        coordinates.append(value)
    modes = [c for c in item if local_name(c.tag).startswith("wrap")]
    if len(modes) != 1 or len(item.findall(ns.qn("wp:extent"))) != 1:
        return None
    wrap = modes[0]
    boxes = list(item.iter(ns.qn("w:txbxContent")))
    insets = None
    if wrap.tag == ns.qn("wp:wrapNone") and len(boxes) == 1:
        # A fixed, unlinked box has its own flow. Autofit could change its
        # geometry, so do not silently treat it as a fixed overlay.
        props = list(item.iter(ns.qn("wps:bodyPr")))
        if len(props) != 1 or next(item.iter(ns.qn("wps:linkedTxbx")), None) is not None:
            return None
        body = props[0]
        if (
            body.get("rot", "0") != "0"
            or body.get("vert", "horz") != "horz"
            or body.get("anchor", "t") != "t"
            or body.get("wrap", "square") != "square"
            or len(body) != 1
            or body[0].tag != ns.qn("a:noAutofit")
        ):
            return None
        nums = []
        for key, default in (
            ("lIns", "91440"),
            ("tIns", "45720"),
            ("rIns", "91440"),
            ("bIns", "45720"),
        ):
            value = parse_int(body.get(key, default))
            if value is None or not 0 <= value <= 25_400_000:
                return None
            nums.append(value)
        insets = (nums[0], nums[1], nums[2], nums[3])
        mode = "none"
    elif allow_picture and wrap.tag == ns.qn("wp:wrapNone") and not boxes:
        blips = list(item.iter(ns.qn("a:blip")))
        if (
            len(blips) != 1
            or not blips[0].get(ns.qn("r:embed"))
            or ns.qn("r:link") in blips[0].attrib
        ):
            return None
        mode = "none"
    elif wrap.tag == ns.qn("wp:wrapSquare") and not boxes:
        mode = wrap.get("wrapText", "")
        if mode not in ("left", "right", "bothSides", "largest"):
            return None
    else:
        return None
    effects = item.find(ns.qn("wp:effectExtent"))
    offsets = []
    for side in "LTRB":
        dist = parse_int(wrap.get("dist" + side, item.get("dist" + side, "0")))
        effect = parse_int(effects.get(side.lower(), "0")) if effects is not None else 0
        if (
            dist is None
            or effect is None
            or not 0 <= dist <= 25_400_000
            or not 0 <= effect <= 25_400_000
        ):
            return None
        offsets.append(dist + effect)
    return Anchor(
        coordinates[0],
        coordinates[1],
        mode,
        (offsets[0], offsets[1], offsets[2], offsets[3]),
        insets,
    )
