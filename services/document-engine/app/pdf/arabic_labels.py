"""Read short right-to-left index labels and footers without trusting ToUnicode.

Only explicit horizontal text matrices, known glyph mappings and visible ink
are eligible. Never emit arbitrary text, font data or the content stream.
"""

from __future__ import annotations

import math
import re
import unicodedata
from dataclasses import dataclass
from io import BytesIO
from typing import Any

import pikepdf
from fontTools.ttLib import TTFont

from app.pdf.errors import PdfAnalysisError, PdfFailure
from app.pdf.limits import PdfLimits


@dataclass(frozen=True)
class Label:
    x: float
    y: float
    value: str


def normalize(value: str) -> str | None:
    value = unicodedata.normalize("NFKC", value).strip()
    if re.fullmatch("[ء-غف-ي]", value):
        return value
    if not re.fullmatch(r"(?:[0-9]+|[\u0660-\u0669]+|[\u06f0-\u06f9]+)", value):
        return None
    if len(value) > 5 or int(value[0]) == 0:
        return None
    return str(int(value))


def _digit_map(font: Any) -> dict[int, str]:
    if str(font.get("/Subtype")) != "/Type0" or str(font.get("/Encoding")) != "/Identity-H":
        return {}
    descendants = font.get("/DescendantFonts")
    if not descendants or len(descendants) != 1:
        return {}
    child = descendants[0]
    if (
        str(child.get("/Subtype")) != "/CIDFontType2"
        or str(child.get("/CIDToGIDMap", "/Identity")) != "/Identity"
    ):
        return {}
    stream = child.get("/FontDescriptor", {}).get("/FontFile2")
    if not isinstance(stream, pikepdf.Stream) or int(str(stream.get("/Length", 0))) > 8_000_000:
        return {}
    data = stream.read_bytes()
    if len(data) > 16_000_000 or not data.startswith(b"\x00\x01\x00\x00"):
        return {}
    candidates: dict[int, set[str | None]] = {}
    with TTFont(BytesIO(data), lazy=True) as tt:
        table = tt.getBestCmap() or {}
        if len(table) > 65536:
            return {}
        for cp, name in table.items():
            gid = tt.getGlyphID(name)
            if not gid or not 0 <= cp <= 0x10FFFF:
                continue
            char = unicodedata.normalize("NFKC", chr(cp))
            if char.isdecimal() and len(char) == 1:
                char = str(int(char))
            elif char != " ":
                char = normalize(char) or ""
            candidates.setdefault(gid, set()).add(char or None)
    mapping = {}
    for gid, chars in candidates.items():
        if len(chars) == 1:
            value = next(iter(chars))
            if value:
                mapping[gid] = value
    return mapping


class LabelReader:
    """Font identities are local to one input PDF."""

    def __init__(self, limits: PdfLimits) -> None:
        self.limits = limits
        self.maps: dict[tuple[int, int], dict[int, str]] = {}

    def _decode(self, font: Any, data: bytes) -> str | None:
        if font is None or not 1 <= len(data) <= 16:
            return None
        if str(font.get("/Encoding")) == "/WinAnsiEncoding" and str(font.get("/Subtype")) in {
            "/TrueType",
            "/Type1",
        }:
            return normalize(data.decode("latin1"))
        if len(data) % 2 or not font.is_indirect:
            return None
        key = font.objgen
        if key not in self.maps:
            if len(self.maps) >= 128:
                raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "font limit")
            try:
                self.maps[key] = _digit_map(font)
            except MemoryError:
                raise
            except Exception:
                # A malformed embedded font cannot provide evidence.
                self.maps[key] = {}
        mapping = self.maps[key]
        value = "".join(
            mapping.get(int.from_bytes(data[i : i + 2], "big"), "?") for i in range(0, len(data), 2)
        )
        return normalize(value)

    def read(self, page: Any, width: float, *, index: bool) -> list[Label]:
        # Limit parsing to operators affecting text positions and appearance.
        operations = pikepdf.parse_content_stream(
            page, operators="q Q cm BT ET Tf Tm Td TD T* Tr Tj TJ ' \""
        )
        if len(operations) > self.limits.max_objects_per_page:
            raise PdfAnalysisError(PdfFailure.LIMIT_EXCEEDED, "page operator limit")
        fonts = page.resources.get("/Font", {})
        labels = []
        font = None
        matrix = None
        identity = True
        visible = True
        stack = []
        for operation in operations:
            args: Any = operation.operands
            operator = operation.operator
            op = str(operator)
            if op == "q":
                stack.append((font, identity, visible))
            elif op == "Q":
                if not stack:
                    return []
                font, identity, visible = stack.pop()
            elif op == "cm":
                identity = False
            elif op == "Tr":
                visible = bool(args and int(args[0]) in (0, 1, 2))
            elif op == "Tf":
                font = fonts.get(str(args[0])) if len(args) == 2 else None
            elif op == "Tm":
                matrix = tuple(float(n) for n in args)
            elif op in {"Tj", "TJ"}:
                position, matrix = matrix, None
                if not visible or not identity or not position or position[:4] != (1, 0, 0, 1):
                    continue
                if len(position) != 6 or not args:
                    continue
                x, y = position[4:]
                if not math.isfinite(x + y) or not (
                    (0 < y < 75 and abs(x - width / 2) < 55) or (index and x < width * 0.30)
                ):
                    continue
                parts = args[0] if op == "TJ" else args
                if len(parts) > 32:
                    continue
                data = b"".join(bytes(v) for v in parts if isinstance(v, pikepdf.String))
                value = self._decode(font, data)
                if value is not None:
                    labels.append(Label(x, y, value))
            else:
                matrix = None
        return labels
