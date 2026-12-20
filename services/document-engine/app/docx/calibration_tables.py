"""Bounded mode-14 table experiments for approved local calibration only."""

from __future__ import annotations

from typing import Any
from xml.etree.ElementTree import Element

from app.docx.document import _related_root
from app.docx.model import ParagraphNode, StructuralModel, TableNode
from app.docx.namespaces import Namespaces
from app.docx.package import REL_SETTINGS, REL_STYLES, DocxPackage
from app.docx.units import parse_int


def _symmetric_margin(style: Element, ns: Namespaces) -> int | None:
    q = ns.qn
    margins = list(style.iter(q("w:tblCellMar")))
    if len(margins) != 1 or style.find(f"{q('w:tblPr')}/{q('w:tblCellMar')}") is not margins[0]:
        return None
    if any(list(style.iter(q(key))) for key in ("w:tcMar", "w:tblCellSpacing")):
        return None
    sides = [side for side in margins[0] if side.tag not in (q("w:top"), q("w:bottom"))]
    if len(sides) != 2 or {s.tag for s in sides} != {q("w:left"), q("w:right")}:
        return None
    if any(s.get(q("w:type")) != "dxa" for s in sides):
        return None
    left, right = (parse_int(s.get(q("w:w"))) for s in sides)
    return left if left is not None and left == right and 60 <= left <= 360 else None


def _plain_grid(element: Element, table: TableNode, ns: Namespaces) -> bool:
    """Absence of resolved rules alone is insufficient evidence of an unruled grid."""
    q = ns.qn
    if (
        table.style_id is not None
        or table.outer_rules != (None, None)
        or table.width_type != "dxa"
        or not table.grid
        or min(table.grid) <= 0
        or sum(table.grid) != table.width_twips
        or table.floating
        or table.indent_twips is None
        or table.rtl
        or len(element.findall(q("w:tblGrid"))) != 1
        or any(
            element.find(".//" + q(k)) is not None
            for k in ("w:tblStyle", "w:tblBorders", "w:tblGridChange", "w:tcPrChange")
        )
    ):
        return False
    sides = {q(k) for k in ("w:top", "w:left", "w:bottom", "w:right")}
    return all(
        len(b) == 4
        and {e.tag for e in b} == sides
        and all(e.get(q("w:val")) in ("nil", "none") for e in b)
        for b in element.iter(q("w:tcBorders"))
    )


def mode14(package: DocxPackage, ns: Namespaces) -> bool:
    """Require one explicit Word 2010 compatibility setting."""
    q = ns.qn
    settings = _related_root(package, package.main_document_part(), REL_SETTINGS)
    if settings is None:
        return False
    modes = [
        item
        for item in settings.findall(f"{q('w:compat')}/{q('w:compatSetting')}")
        if item.get(q("w:name")) == "compatibilityMode"
    ]
    return (
        len(modes) == 1
        and modes[0].get(q("w:val")) == "14"
        and modes[0].get(q("w:uri")) == "http://schemas.microsoft.com/office/word"
    )


def table_insets(
    package: DocxPackage,
    ns: Namespaces,
    model: StructuralModel,
    *,
    legacy: bool | None = None,
    root: Element | None = None,
) -> dict[str, int]:
    """Resolve explicit symmetric margins only for unambiguous top-level tables."""
    if not model.tables or not (mode14(package, ns) if legacy is None else legacy):
        return {}
    q = ns.qn
    main = package.main_document_part()
    styles = _related_root(package, main, REL_STYLES)
    if styles is None:
        return {}
    margins: dict[str, int | None] = {}
    defaults = []
    plain_default = False
    for style in styles.findall(q("w:style")):
        if style.get(q("w:type")) != "table":
            continue
        name = style.get(q("w:styleId"))
        if not name or name in margins:
            return {}
        margins[name] = _symmetric_margin(style, ns)
        if style.get(q("w:default")) in ("1", "true", "on"):
            defaults.append(name)
            plain_default = not any(
                style.find(".//" + q(k)) is not None
                for k in ("w:basedOn", "w:tblBorders", "w:tcBorders", "w:tblStylePr")
            )
    default = defaults[0] if len(defaults) == 1 else ""
    if root is None:
        root = package.parse_part(main)
    roots = root.findall(f"{q('w:body')}/{q('w:tbl')}")
    if len(roots) != len(model.tables):
        return {}
    result = {}
    for index, (element, table) in enumerate(zip(roots, model.tables, strict=True), 1):
        if table.locator.node_id != f"main/body/tbl:{index}":
            return {}
        margin = margins.get(table.style_id or default)
        if not margin:
            continue
        if all(table.outer_rules):
            if table.indent_twips != 0:
                continue
        elif not plain_default or not _plain_grid(element, table, ns):
            continue
        if any(
            element.find(".//" + q(key)) is not None
            for key in ("w:tblPrEx", "w:tblCellMar", "w:tcMar", "w:tblCellSpacing", "w:tblPrChange")
        ):
            continue
        result[table.locator.node_id] = margin
    return result


def adjust_tables(
    data: dict[str, Any], nodes: list[ParagraphNode], model: StructuralModel, insets: dict[str, int]
) -> list[str]:
    """Account for cell margins without changing column order or overflowing the sheet."""
    targets = {
        t.rows[0].cells[0].paragraph_ids[0]: t
        for t in model.tables
        if t.locator.node_id in insets
        and t.rows
        and t.rows[0].cells
        and t.rows[0].cells[0].paragraph_ids
    }
    adjusted = []
    for section in data["sections"]:
        for item in section["items"]:
            if not item.get("cells"):
                continue
            key = nodes[item["cells"][0]["items"][0]["id"]].locator.node_id
            table = targets.get(key)
            if table is None or table.alignment not in (None, "start", "center"):
                continue
            plain = table.outer_rules == (None, None)
            if item.get("noHorizontalEdges") and not plain:
                continue
            margin = insets[table.locator.node_id] / 20
            widths = item["widths"]
            x, tail = item["x"], item["tail"]
            if table.width_type == "pct" and table.width_twips == 5000:
                # Only use a stored grid corroborating the expanded outside width.
                grid = [v / 20 for v in table.grid]
                if (
                    len(grid) != len(widths)
                    or abs(sum(grid) - sum(widths) - 2 * margin) > 0.001
                    or any(g < w for g, w in zip(grid, widths, strict=True))
                ):
                    continue
                widths = grid
                x -= margin
                tail -= margin
            elif plain and table.alignment == "center":
                # Symmetric padding preserves the stored grid's centre.
                pass
            elif table.width_type in ("dxa", "auto") and table.alignment != "center":
                shift = margin if table.rtl else -margin
                x += shift
                tail -= shift
            else:
                continue
            if x < -section["left"] or tail < -section["right"] or min(widths) <= 2 * margin:
                continue
            # The fixed template already supplies three points on each side.
            extra = margin - 3
            rows = [p for cell in item["cells"] for p in cell["items"]]
            column = 0
            fits = True
            for cell in item["cells"]:
                end = column + cell["span"]
                inner = sum(widths[column:end]) - 2 * margin
                if any(
                    row["boxWidth"] + row["left"] + row["right"] + max(row["first"], row["hanging"])
                    > inner
                    for row in cell["items"]
                ):
                    fits = False
                    break
                column = end % len(widths)
            if not fits:
                continue
            for row in rows:
                row["left"] += extra
                row["right"] += extra
            if plain:
                item["noHorizontalEdges"] = True
            item.update(x=x, tail=tail, widths=widths)
            adjusted.append(table.locator.node_id)
    return adjusted
