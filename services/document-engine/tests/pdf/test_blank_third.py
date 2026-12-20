"""Formatting-only checks for the physical third PDF page in both profiles."""

import hashlib

import pytest

from app.pdf.arabic_formatting import inspect_arabic
from app.pdf.formatting import inspect_formatting
from tests.pdf.builder import document, font, page, serialize, text


@pytest.mark.parametrize("inspect", [inspect_arabic, inspect_formatting])
@pytest.mark.parametrize(
    "content,blank",
    [
        (b"", True),
        (b"1 g 20 20 40 40 re f\n", True),
        (text("3", x=299, y=45), False),
        (text("Heading", x=224, y=804), False),
        (b"0.96 g 50 60 12 12 re f\n", False),
        (b"1 0 0 rg 200 320 150 21 re f\n", False),
    ],
)
def test_third_physical_page(inspect, content, blank):
    pdf = document()
    fonts = {"F1": font(pdf)}
    for data in [text("Cover"), b"", content, text("Introduction")]:
        pdf.pages.append(page(pdf, data, fonts=fonts))
    data = serialize(pdf)
    report = inspect(data, expected_sha256=hashlib.sha256(data).hexdigest(), document_id="sample")
    third = report["measurements"][2]
    assert third["blank"] is blank
    assert ({"code": "THIRD_PAGE_NOT_BLANK", "page": 3} in report["issues"]) is (not blank)
    if blank:
        assert not third.get("review")
        assert not any(r.get("page") == 3 for r in report.get("review", []))
    assert third["a4"]


@pytest.mark.parametrize("inspect", [inspect_arabic, inspect_formatting])
def test_third_page_is_not_optional(inspect):
    pdf = document()
    for _ in range(2):
        pdf.pages.append(page(pdf, b""))
    data = serialize(pdf)
    report = inspect(data, expected_sha256=hashlib.sha256(data).hexdigest(), document_id="short")
    assert report["issues"] == [{"code": "THIRD_PAGE_MISSING", "page": 3}]
