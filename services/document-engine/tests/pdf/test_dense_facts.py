"""Keep every text site in dense PDFs without exceeding the shared fact ceiling."""

import hashlib
import json
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from app.engine.evaluation.limits import EvaluationLimits
from app.pdf import heuristics
from app.pdf.analyzer import analyze
from app.pdf.errors import PdfAnalysisError, PdfFailure
from tests.pdf.builder import composite_font, composite_text, document, page, serialize


def _arabic_pages():
    pdf = document()
    line = "هذه أطروحة جامعية مقدمة إلى كلية الدراسات العليا في الجامعة الإسلامية بغزة"
    line = line.replace(" ", "")
    font, glyphs = composite_font(pdf, line)
    body = b"".join(
        composite_text(line[i:], glyphs, y=710 - i * 22, size=14 if i else 16) for i in range(12)
    )
    for _ in range(2):
        pdf.pages.append(page(pdf, body, fonts={"F1": font}))
    return serialize(pdf)


def _read(data):
    return analyze(data, document_id="dense-pdf", expected_sha256=hashlib.sha256(data).hexdigest())


def test_dense_pdf_retains_all_spans_and_reconstructs_each_fact():
    data = _arabic_pages()
    full = _read(data)
    assert "pdfStyleMembers" not in full["structuralModel"]
    assert len(full["factSet"]["facts"]) > 100
    # A lower threshold exercises the production path with a tiny in-memory PDF.
    with patch("app.pdf.facts.EvaluationLimits", return_value=EvaluationLimits(max_facts=100)):
        dense = _read(data)
    assert len(dense["factSet"]["facts"]) <= 100
    members = dense["structuralModel"].pop("pdfStyleMembers")
    assert len(members) == 2
    assert all(len(sites) == 10 for sites in members.values())
    assert dense["structuralModel"] == full["structuralModel"]
    assert dense["citationAnalysis"] == full["citationAnalysis"]
    restored = []
    for fact in dense["factSet"]["facts"]:
        restored.append(fact)
        location = fact.get("location", {})
        for site in members.get(location.get("nodeId"), []):
            restored.append({**fact, "location": {**location, "nodeId": site}})
    assert sorted(map(json.dumps, restored)) == sorted(map(json.dumps, full["factSet"]["facts"]))


def test_too_many_distinct_observations_are_never_silently_dropped():
    with (
        patch("app.pdf.facts.EvaluationLimits", return_value=EvaluationLimits(max_facts=30)),
        pytest.raises(PdfAnalysisError) as error,
    ):
        _read(_arabic_pages())
    assert error.value.code == PdfFailure.LIMIT_EXCEEDED


def test_heading_scan_does_not_rescan_the_document_for_every_line():
    lines = [
        SimpleNamespace(text="References" if i in (0, 120) else "body", document_index=i)
        for i in range(250)
    ]
    with patch.object(
        heuristics, "is_reference_heading", wraps=heuristics.is_reference_heading
    ) as f:
        assert heuristics.detect_reference_regions(lines) == []
    assert f.call_count == len(lines)
