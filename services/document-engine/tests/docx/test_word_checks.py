"""Only generated fixtures. Test both analyzer and correction paths."""

import hashlib
import json

import pytest

from app.docx.analyzer import AnalysisRequest, analyze
from app.engine.evaluation.engine import DeterministicRuleEngine
from app.engine.facts.model import DocumentFactSet
from app.engine.rules.outcomes import Outcome
from app.smartfix.service import _plan_once, apply_plan, parse_rules, plan_for_document
from tests.docx.builder import DocxBuilder, W, run, section_properties
from tests.docx.test_citations import citation_field, source, with_store
from tests.docx.test_template_layout import BLANK, PAGE
from tests.docx.test_thesis_layout import HEADING, NEW, facts, fonts, p, table, values
from tests.smartfix.support import document, element, rule
from tests.smartfix.test_ai_formatting import request


def read(data):
    return json.loads(
        analyze(
            AnalysisRequest("doc", data, hashlib.sha256(data).hexdigest(), retain_text=False)
        ).artifact.content
    )["factSet"]


def test_regions_and_real_correction():
    sample = (
        p("Title")
        + p("Chapter 1", HEADING)
        + p("Body")
        + p("العربية")
        + p("x", font="Cambria Math")
        + table()
    )
    data = DocxBuilder(
        body=sample.replace('w:val="24"', 'w:val="20"') + section_properties()
    ).build()
    before = read(data)
    assert values(before, "bodyFontSize") == ["10"]
    assert values(before, "tableCellFontSize") == ["10"]
    rules = [
        rule(
            "BODY.SIZE",
            element("bodyFontSize"),
            "EQUALS",
            {"type": "NUMBER", "number": 12},
            unit="POINT",
        )
    ]
    req = request(data, rules, [])
    plan = plan_for_document(req)
    assert len(plan.actions) == 1
    result = apply_plan(data, req.expected_sha256, plan.to_json(), plan.hash_hex())
    assert result.manifest.integrity.mismatches() == ()
    after = read(result.content)
    assert values(after, "tableCellFontSize") == ["10"]
    assert values(before, "fontSize") == ["10"] * 5
    assert values(after, "fontSize") == ["10", "10", "12", "10", "10"]
    assert values(after, "bodyFontSize") == ["12"]
    assert (
        DeterministicRuleEngine()
        .evaluate(DocumentFactSet.from_json(after), parse_rules(rules)[0].definition)
        .outcome
        == Outcome.PASS
    )
    assert hashlib.sha256(data).hexdigest() == req.expected_sha256


def test_page_three_blank_missing_visible_and_missing_font():
    first = p("Cover") + p("Declaration", NEW)
    third = BLANK.replace("<w:pPr>", "<w:pPr>" + NEW)
    assert values(facts(first), "referenceThirdPageBlank") == [False]
    assert values(facts(first + third + p("Abstract", NEW)), "referenceThirdPageBlank") == [True]
    assert values(facts(first + p("Visible", NEW)), "referenceThirdPageBlank") == [False]
    assert not values(facts(first + p("X", NEW, font="Unknown")), "referenceThirdPageBlank")


@pytest.mark.parametrize("number", [1, 2])
def test_caption_sequence_and_chapter_start(number):
    fs = facts(
        p("Cover")
        + p("Chapter 1", HEADING + NEW)
        + p(f"Table (1.{number})", style="Caption")
        + table()
    )
    assert values(fs, "captionSequenceMatches") == [number == 1]
    assert values(fs, "captionChapterMatches") == [True]
    assert values(
        facts(p("Cover") + p("Chapter 1", HEADING + (NEW if number == 1 else ""))),
        "referenceChaptersStartPage",
    ) == [number == 1]


def index_doc(label="2", target="_Toc1", start=1):
    body = (
        '<w:p><w:pPr><w:rPr><w:sz w:val="24"/></w:rPr></w:pPr>'
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>TOC </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        '<w:hyperlink w:anchor="_Toc1">'
        + run("Chapter ", fonts())
        + '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        "<w:r><w:instrText>PAGEREF _Toc1</w:instrText></w:r>"
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>'
        + run(label, fonts())
        + '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:hyperlink>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
        + p("Chapter 1", NEW + HEADING)
        .replace("</w:pPr>", f'</w:pPr><w:bookmarkStart w:id="1" w:name="{target}"/>')
        .replace("</w:p>", '<w:bookmarkEnd w:id="1"/></w:p>')
    )
    extra = (
        '<w:footerReference w:type="default" r:id="rIdFooterdefault"/>'
        + f'<w:pgNumType w:fmt="decimal" w:start="{start}"/>'
    )
    return DocxBuilder(
        body=body + section_properties(bottom=1700, extra=extra),
        footers={"default": f'<w:ftr xmlns:w="{W}"><w:p>{PAGE}</w:p></w:ftr>'},
    ).build()


def test_index_and_numbering():
    fs = read(index_doc())
    assert values(fs, "indexBookmarksResolved") == [True]
    assert values(fs, "referenceNumberingContinuous") == [True], fs["coverage"][-22:]
    assert values(fs, "referenceIndexPagesMatch") == [True]
    assert values(read(index_doc("3")), "referenceIndexPagesMatch") == [False]
    assert values(read(index_doc(target="_Toc2")), "indexBookmarksResolved") == [False]
    assert values(read(index_doc(start=3)), "referenceNumberingContinuous") == [False]


def test_native_styles_and_smartfix_evidence():
    store = with_store(source("A"))
    path = "customXml/item1.xml"
    store["raw_parts"][path] = store["raw_parts"][path].replace(
        b"<b:Sources ", b'<b:Sources StyleName="APA 7th Edition" '
    )
    data = DocxBuilder(body=citation_field("A"), **store).build()
    rules = [
        rule(
            "APA.STYLE",
            document("declaredBibliographyStyle"),
            "EQUALS",
            {"type": "STRING", "text": "APA_7"},
            autofix="NONE",
        ),
        rule(
            "REF.SOURCE",
            element("nativeSourceResolved", "CITATION"),
            "EQUALS",
            {"type": "BOOLEAN", "boolean": True},
            autofix="NONE",
        ),
    ]
    req = request(data, rules, [])
    _, _, preview = _plan_once(req)
    for definition in parse_rules(rules):
        for measured in (preview, DocumentFactSet.from_json(read(data))):
            assert (
                DeterministicRuleEngine().evaluate(measured, definition.definition).outcome
                == Outcome.PASS
            )


def test_equations_are_measured_separately_and_never_restyled():
    math = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><w:rPr><w:sz w:val="18"/></w:rPr><m:t>x</m:t></m:r></m:oMath>'
    body = p("Chapter 1", HEADING) + p("Body") + p("Embedded").replace("</w:p>", math + "</w:p>")
    fs = facts(body)
    assert values(fs, "bodyFontSize") == ["12"]
    assert values(fs, "equationRunSize") == ["9"]
    assert values(facts(body.replace('<w:sz w:val="18"/>', "")), "equationRunSize") == []


def test_scope_does_not_swallow_partial_run_unknowns():
    fs = facts(p("Chapter 1", HEADING) + p("Body").replace("</w:p>", run(" more") + "</w:p>"))
    assert any(
        c.get("property") == "bodyFontSize" and c["status"] == "PARTIAL" for c in fs["coverage"]
    )


def test_numbering_only_restarts_once_and_does_not_use_cached_footer():
    ref = '<w:footerReference w:type="default" r:id="rIdFooterdefault"/>'

    def setup(fmt, start):
        return section_properties(
            bottom=1700, extra=ref + f'<w:pgNumType w:fmt="{fmt}" w:start="{start}"/>'
        )

    for start in (1, 2):
        data = DocxBuilder(
            body=p("Abstract", setup("upperRoman", 1))
            + p("Introduction")
            + setup("decimal", start),
            footers={"default": f'<w:ftr xmlns:w="{W}"><w:p>{PAGE}</w:p></w:ftr>'},
        ).build()
        fs = read(data)
        assert values(fs, "referenceNumberingContinuous") == [start == 1]


def test_absent_or_conflicting_citation_style_does_not_prove_apa():
    store = with_store(source("A"))
    path = "customXml/item1.xml"
    for label in [b"APA.XSL", b'IEEE.XSL" StyleName="APA7']:
        original = store["raw_parts"][path]
        store["raw_parts"][path] = original.replace(b"APA.XSL", label)
        fs = read(DocxBuilder(body=citation_field("A"), **store).build())
        assert not any(
            f["scope"].get("property") == "declaredBibliographyStyle" for f in fs["facts"]
        )
        store["raw_parts"][path] = original


def test_caption_coverage_requires_one_to_one_mapping():
    label = p("Table (1.1)", '<w:jc w:val="left"/>', style="Caption")
    for objects, expected in [
        (label + table(), "COMPLETE"),
        (table() + label + table(), "PARTIAL"),
    ]:
        fs = facts(p("Chapter 1", HEADING) + objects)
        assert any(
            c.get("elementType") == "CAPTION"
            and c.get("property") == "fontSize"
            and c["status"] == expected
            for c in fs["coverage"]
        )
