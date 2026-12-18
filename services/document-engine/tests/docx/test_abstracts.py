"""Phase 1: generated DOCX bytes through the real analyzer and rule evaluator."""

import hashlib
import json

import pytest

from app.docx.analyzer import AnalysisRequest, analyze
from app.engine.evaluation.engine import DeterministicRuleEngine
from app.engine.facts.model import DocumentFactSet
from app.engine.rules.outcomes import Outcome
from tests.docx.builder import DocxBuilder, paragraph, run
from tests.engine.conftest import rule

EN_AR = "THESIS_EN_ABSTRACT_AR"
EN_EN = "THESIS_EN_ABSTRACT_EN"
AR_AR = "THESIS_AR_ABSTRACT_AR"
AR_EN = "THESIS_AR_ABSTRACT_EN"


def _facts(body):
    content = DocxBuilder(body=body).build()
    digest = hashlib.sha256(content).hexdigest()
    request = AnalysisRequest(
        document_id="thesis", content=content, expected_sha256=digest, retain_text=False
    )
    artifact = analyze(request).artifact
    assert hashlib.sha256(content).hexdigest() == digest
    payload = json.loads(artifact.content)["factSet"]
    assert "Confidential" not in json.dumps(payload)
    return payload


def _result(payload, key=EN_AR, minimum=200):
    scope = {"kind": "SECTION", "sectionKey": key}
    if minimum is None:
        case = rule(
            {**scope, "property": "abstractPresent"}, "EQUALS", {"type": "BOOLEAN", "boolean": True}
        )
    else:
        case = rule(
            {**scope, "property": "abstractWordCount"},
            "GREATER_THAN_OR_EQUAL",
            {"type": "NUMBER", "number": minimum},
            unit="WORDS",
        )
    return DeterministicRuleEngine().evaluate(DocumentFactSet.from_json(payload), case)


def _en(arabic):
    return (
        paragraph("Abstract")
        + paragraph("Confidential findings")
        + paragraph("ملخص الدراسة")
        + arabic
    )


@pytest.mark.parametrize(
    ("size", "outcome"), [(199, Outcome.FAIL), (200, Outcome.PASS), (201, Outcome.PASS)]
)
def test_threshold_is_for_the_arabic_body_only(size, outcome):
    body = _en(paragraph("كَلِمَة " * size)) + paragraph("Epigraph Page") + paragraph("كلمات إضافية")
    payload = _facts(body)
    assert _result(payload).outcome == outcome
    assert _result(payload, EN_EN, 3).outcome == Outcome.FAIL
    assert _result(payload, EN_AR, 150).outcome == Outcome.PASS
    assert _result(payload, EN_AR, None).outcome == Outcome.PASS
    assert _result(payload, AR_EN, 1).outcome == Outcome.INDETERMINATE
    assert payload == _facts(body)
    evidence = next(
        f
        for f in payload["facts"]
        if f["scope"].get("sectionKey") == EN_AR and f.get("unit") == "WORDS"
    )
    assert evidence["value"]["number"] == str(size)
    assert evidence["location"]["nodeId"] == "main/body/p:3"
    assert "page" not in evidence["location"]
    assert any("endExclusive=main/body/p:5" in c.get("note", "") for c in payload["coverage"])


def test_arabic_thesis_short_english_abstract_is_present_and_separate():
    payload = _facts(
        paragraph("مُلَخَّص الرسالة")
        + paragraph("نص عربي")
        + paragraph(" Abstract: ")
        + paragraph("Short text")
        + paragraph("اْلإِهدَاْءُ")
    )
    assert _result(payload, AR_AR, 2).outcome == Outcome.PASS
    assert _result(payload, AR_EN, None).outcome == Outcome.PASS
    assert _result(payload, AR_EN, 3).outcome == Outcome.FAIL
    assert _result(payload).outcome == Outcome.INDETERMINATE


@pytest.mark.parametrize(
    ("key", "prompt"),
    [
        (EN_EN, "This Abstract should be written in a paragraph base not as points bases."),
        (EN_EN, "Methodology: How you went about solving the problem"),
        (EN_EN, "Results:   What you managed to achieve, and how far it meets your objectives."),
        (EN_EN, "It is suggested that the abstract be structured as follows:"),
        (AR_AR, "يقترح أن يتضمن الملخص البنود التالية:"),
        (AR_AR, 'أداة الدراسة: "إن وجدت"'),
        (AR_AR, "منهج الدراسة: اعتمد الباحث المنهج"),
        (AR_AR, "أهم نتائج الدراسة: (لا تزيد عن 3 سطور)"),
        (AR_AR, "هدف الدراسة:"),
        (AR_AR, "\u200fهذا القالب جاهز للكتابة عليه مباشرة."),
    ],
)
def test_one_leftover_instruction_is_not_an_abstract(key, prompt):
    if key == AR_AR:
        first, second, text, end, other = "ملخص الرسالة", "Abstract", "Short text", "الإهداء", AR_EN
    else:
        first, second, text, end, other = "Abstract", "ملخص الدراسة", "نص عربي", "Dedication", EN_AR
    body = "".join(paragraph(s) for s in (first, prompt, second, text, end))
    payload = _facts(body)
    assert _result(payload, key, None).outcome == Outcome.INDETERMINATE
    assert _result(payload, key, 1).outcome == Outcome.INDETERMINATE
    assert _result(payload, other, 2).outcome == Outcome.PASS
    assert not any(f["scope"].get("sectionKey") == key for f in payload["facts"])


def test_remaining_guidance_cannot_tip_a_count_over_the_threshold():
    body = _en(paragraph("نتيجة " * 199) + paragraph("يقترح أن يتضمن الملخص البنود التالية:"))
    payload = _facts(body + paragraph("Dedication"))
    assert _result(payload).outcome == Outcome.INDETERMINATE
    assert _result(payload, EN_EN, 2).outcome == Outcome.PASS


def test_page_break_does_not_end_the_count_or_certify_a_page_limit():
    first = paragraph("نتيجة " * 100)
    second = paragraph("نتيجة " * 100, properties="<w:pageBreakBefore/>")
    payload = _facts(_en(first + second) + paragraph("Dedication"))
    assert _result(payload, EN_AR, 200).outcome == Outcome.PASS
    assert _result(payload, EN_AR, 201).outcome == Outcome.FAIL
    assert {
        f["scope"]["property"] for f in payload["facts"] if f["scope"].get("sectionKey") == EN_AR
    } == {"abstractPresent", "abstractWordCount"}


def test_completed_study_labels_are_not_template_instructions():
    body = paragraph("ملخص الرسالة") + paragraph("هدف الدراسة:") + paragraph("قياس الأداء")
    body += paragraph("منهج الدراسة: اعتمد الباحث المنهج الوصفي")
    body += paragraph("Abstract") + paragraph("Results: Response improved.") + paragraph("الإهداء")
    payload = _facts(body)
    assert _result(payload, AR_AR, 10).outcome == Outcome.PASS
    assert _result(payload, AR_AR, 11).outcome == Outcome.FAIL
    assert _result(payload, AR_EN, 3).outcome == Outcome.PASS


def test_split_word_hidden_deleted_inserted_and_numbers():
    runs = run("نتا") + run("ئج ", "<w:b/>") + run("سري ", "<w:vanish/>")
    runs += "<w:del>" + run("قديم ") + "</w:del><w:ins>" + run("جديد 3.5") + "</w:ins>"
    payload = _facts(_en("<w:p>" + runs + "</w:p>") + paragraph("Dedication"))
    assert _result(payload, minimum=3).outcome == Outcome.PASS
    assert _result(payload, minimum=4).outcome == Outcome.FAIL


@pytest.mark.parametrize(
    "extra",
    [
        "",
        paragraph("ملخص الدراسة") + paragraph("Dedication"),
        paragraph("Unknown heading", properties='<w:outlineLvl w:val="0"/>')
        + paragraph("Dedication"),
        paragraph("(Simplefied Arabic , font size 14, bold B)") + paragraph("Epigraph"),
        "<w:tbl><w:tr><w:tc>"
        + paragraph("نص")
        + "</w:tc></w:tr></w:tbl>"
        + paragraph("Dedication"),
    ],
)
def test_ambiguous_or_unbounded_abstract_never_gets_a_number(extra):
    payload = _facts(_en(paragraph("كلمة " * 205)) + extra)
    assert _result(payload).outcome == Outcome.INDETERMINATE
    assert not any(f["scope"].get("sectionKey") == EN_AR for f in payload["facts"])


def test_missing_or_empty_is_not_a_zero_word_measurement():
    for body in (
        _en("") + paragraph("Dedication"),
        paragraph("Declaration")
        + paragraph("Abstract")
        + paragraph("Study")
        + paragraph("Dedication"),
    ):
        payload = _facts(body)
        assert _result(payload, minimum=None).outcome == Outcome.FAIL
        assert _result(payload).outcome == Outcome.INDETERMINATE


TOC = (
    '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC </w:instrText>'
    '<w:fldChar w:fldCharType="separate"/></w:r></w:p>'
    + paragraph("Abstract")
    + '<w:p><w:fldSimple w:instr="PAGEREF ref1">'
    + run("123")
    + "</w:fldSimple></w:p>"
    + paragraph("ملخص الدراسة")
    + '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
)


def test_cached_contents_cannot_supply_or_duplicate_either_heading():
    payload = _facts(paragraph("Declaration") + TOC + paragraph("Dedication"))
    assert _result(payload, minimum=None).outcome == Outcome.FAIL
    assert _result(payload).outcome == Outcome.INDETERMINATE
    real = _facts(TOC + _en(paragraph("نص")) + paragraph("Acknowledgments") + TOC)
    assert _result(real, minimum=1).outcome == Outcome.PASS
    assert _result(real, minimum=2).outcome == Outcome.FAIL


def test_unanchored_and_wrong_script_are_not_proof_of_presence_or_absence():
    assert _result(_facts(TOC), minimum=None).outcome == Outcome.INDETERMINATE
    data = _facts(_en(paragraph("Confidential " * 201)) + paragraph("Dedication"))
    assert _result(data).outcome == Outcome.INDETERMINATE


def test_repeated_terminal_label_does_not_silently_truncate_the_second_abstract():
    payload = _facts(
        _en(paragraph("بداية"))
        + paragraph("Dedication")
        + paragraph("نص")
        + paragraph("Dedication")
    )
    assert _result(payload, EN_EN, 2).outcome == Outcome.PASS
    assert _result(payload).outcome == Outcome.INDETERMINATE


def test_unsupported_table_title_is_not_a_proven_absence():
    body = paragraph("Declaration") + paragraph("Abstract") + paragraph("Body")
    body += "<w:tbl><w:tr><w:tc>" + paragraph("ملخص الدراسة") + "</w:tc></w:tr></w:tbl>"
    assert (
        _result(_facts(body + paragraph("Dedication")), minimum=None).outcome
        == Outcome.INDETERMINATE
    )


@pytest.mark.parametrize(
    ("n", "end", "expected"),
    [
        (199, True, "FAIL"),
        (200, True, "PASS"),
        (200, False, "INDETERMINATE"),
        (None, True, "INDETERMINATE"),
    ],
)
def test_http_docx_to_evaluation_without_human_review(client, n, end, expected):
    from app.docx.api import DOCUMENT_ID_HEADER, EXPECTED_SHA_HEADER

    text = "نتيجة " * n if n is not None else "يقترح أن يتضمن الملخص البنود التالية:"
    body = _en(paragraph(text)) + (paragraph("Dedication") if end else "")
    data = DocxBuilder(body=body).build()
    digest = hashlib.sha256(data).hexdigest()
    response = client.post(
        "/analysis/docx",
        content=data,
        headers={
            DOCUMENT_ID_HEADER: "thesis",
            EXPECTED_SHA_HEADER: digest,
            "content-type": "application/octet-stream",
        },
    )
    assert response.status_code == 200
    payload = response.json()["factSet"]
    check = {
        "ruleCode": "ABSTRACT.AR.WORDS",
        "scope": {"kind": "SECTION", "sectionKey": EN_AR, "property": "abstractWordCount"},
        "operator": "GREATER_THAN_OR_EQUAL",
        "unit": "WORDS",
        "expected": {"type": "NUMBER", "number": 200},
        "evaluationMode": "DETERMINISTIC",
        "severity": "MAJOR",
        "blocking": True,
        "ruleSchemaVersion": 2,
    }
    evaluation = client.post("/evaluation", json={"factSet": payload, "rules": [check]})
    assert evaluation.status_code == 200
    result = evaluation.json()["results"][0]
    assert result["outcome"] == expected
    assert result["requiresReview"] is False
