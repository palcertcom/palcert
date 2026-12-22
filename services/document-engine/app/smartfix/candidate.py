"""Only an independently reproducible DOCX can inform an approval.

The external package is never extracted, executed, stored or delivered. Require
the same parts as the engine's replay, including metadata and relationships.
Allow ZIP repacking and XML serialization differences in Word XML only.
"""

from __future__ import annotations

import zipfile
import zlib
from io import BytesIO
from xml.etree.ElementTree import Element

from app.docx.errors import DocxAnalysisError
from app.docx.limits import AnalyzerLimits, ResourceLimitExceededError
from app.docx.xmlsafe import parse_xml_bytes
from app.smartfix.mutate import FixError, FixErrorCode


def _same_xml(left: Element, right: Element) -> bool:
    return (
        left.tag == right.tag
        and left.attrib == right.attrib
        and left.text == right.text
        and left.tail == right.tail
        and len(left) == len(right)
        and all(_same_xml(a, b) for a, b in zip(left, right, strict=True))
    )


def verify_candidate(replay: bytes, candidate: bytes, limits: AnalyzerLimits) -> None:
    failure = FixError(FixErrorCode.PACKAGE_INVALID, "external document differs from safe replay")
    try:
        with (
            zipfile.ZipFile(BytesIO(replay)) as expected,
            zipfile.ZipFile(BytesIO(candidate)) as actual,
        ):
            names = set(expected.namelist())
            if (
                len(names) > 10000
                or len(names) != len(actual.infolist())
                or len(names) != len(expected.infolist())
                or names != set(actual.namelist())
            ):
                raise failure
            remaining = limits.max_total_xml_bytes
            for name in sorted(names):
                one, two = expected.getinfo(name), actual.getinfo(name)
                size = max(one.file_size, two.file_size)
                if (
                    size > min(remaining, limits.max_part_bytes)
                    or two.orig_filename != name
                    or two.flag_bits & 1
                    or two.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}
                ):
                    raise failure
                remaining -= size
                before, after = expected.read(one), actual.read(two)
                if before == after:
                    continue
                if not (
                    name.startswith("word/")
                    and name.endswith(".xml")
                    and _same_xml(parse_xml_bytes(before, limits), parse_xml_bytes(after, limits))
                ):
                    raise failure
    except (
        zipfile.BadZipFile,
        zlib.error,
        EOFError,
        ValueError,
        RuntimeError,
        DocxAnalysisError,
        ResourceLimitExceededError,
    ) as exc:
        raise failure from exc
