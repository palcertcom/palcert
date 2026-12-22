"""Reference fixtures authored in memory. No private manuscripts or font downloads."""

import hashlib
import json
import subprocess
from concurrent.futures import ThreadPoolExecutor

import pytest

from app.docx.analyzer import AnalysisRequest, analyze
from app.docx.fields import index_kind
from app.engine.evaluation.engine import DeterministicRuleEngine
from app.engine.facts.model import DocumentFactSet
from app.engine.rules.outcomes import Outcome
from tests.docx.builder import DocxBuilder, paragraph, run, section_properties
from tests.docx.test_abstracts import AR_EN, EN_AR, _result
from tests.engine.conftest import rule

FONT = "DejaVu Sans Mono"
NEW = "<w:pageBreakBefore/>"
RTL = "<w:bidi/>"
HEADING = '<w:outlineLvl w:val="0"/>'
STALE = '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>1</Pages></Properties>'


def fonts(name=FONT):
    return f'<w:rFonts w:ascii="{name}" w:hAnsi="{name}" w:cs="{name}"/><w:sz w:val="24"/><w:szCs w:val="24"/>'


def p(value, props="", style=None, font=FONT):
    return paragraph(value, properties=props, run_properties=fonts(font), style=style)


def facts(body, geometry=None):
    data = DocxBuilder(
        body=body + (geometry or section_properties()), extended_properties=STALE
    ).build()
    digest = hashlib.sha256(data).hexdigest()
    out = analyze(
        AnalysisRequest(
            document_id="sample", content=data, expected_sha256=digest, retain_text=False
        )
    )
    assert hashlib.sha256(data).hexdigest() == digest
    payload = json.loads(out.artifact.content)["factSet"]
    assert "Confidential" not in json.dumps(payload)
    return payload


def values(fs, key):
    return [
        x["value"].get("boolean", x["value"].get("number", x["value"].get("enumValue")))
        for x in fs["facts"]
        if x["scope"].get("property") == key
    ]


def ceiling(fs, key=EN_AR):
    return (
        DeterministicRuleEngine()
        .evaluate(
            DocumentFactSet.from_json(fs),
            rule(
                {"kind": "SECTION", "sectionKey": key, "property": "abstractPageCount"},
                "LESS_THAN_OR_EQUAL",
                {"type": "NUMBER", "number": 1},
                unit="PAGES",
            ),
        )
        .outcome
    )


def english(two=False, font=FONT):
    return (
        p("Abstract")
        + p("Confidential findings")
        + p("ملخص الرسالة", NEW + RTL)
        + p("كلمة " * 100, RTL, font=font)
        + p("كلمة " * 100, (NEW if two else "") + RTL, font=font)
        + p("Dedication", NEW)
    )


def test_same_words_one_or_two_rendered_pages_on_concurrent_documents():
    with ThreadPoolExecutor(max_workers=2) as group:
        one, two = group.map(facts, [english(), english(True)])
    for payload in (one, two):
        assert _result(payload).outcome == Outcome.PASS
        assert "200" in values(payload, "abstractWordCount")
        assert not values(payload, "pageCount")
        assert "RTL" in values(payload, "textDirection")
    assert values(one, "referencePageCount") == ["3"]
    assert values(two, "referencePageCount") == ["4"]
    assert ceiling(one) == Outcome.PASS and ceiling(two) == Outcome.FAIL
    assert facts(english(True)) == two
    assert ceiling(two, AR_EN) == Outcome.INDETERMINATE


def test_natural_wrap_is_independent_of_saved_statistics_and_manual_breaks():
    fs = facts(
        english(),
        section_properties(width=7500, height=7000, top=720, bottom=720, left=720, right=720),
    )
    assert _result(fs).outcome == Outcome.PASS
    assert ceiling(fs) == Outcome.FAIL
    assert int(values(fs, "referencePageCount")[0]) > 3


def test_inline_break_and_cached_page_hint_are_distinct():
    prefix = p("ملخص الرسالة", RTL) + p("نص عربي", RTL) + p("Abstract", NEW)

    def body(mark):
        return (
            prefix
            + "<w:p>"
            + run("Short ", fonts())
            + "<w:r>"
            + mark
            + "</w:r>"
            + run("text", fonts())
            + "</w:p>"
            + p("الإهداء", NEW + RTL)
        )

    plain = facts(body("<w:lastRenderedPageBreak/>"))
    split = facts(body('<w:br w:type="page"/>'))
    assert ceiling(plain, AR_EN) == Outcome.PASS
    assert ceiling(split, AR_EN) == Outcome.FAIL
    assert _result(split, AR_EN, 2).outcome == Outcome.PASS


@pytest.mark.parametrize(
    ("name", "reason"),
    [("Not installed", "LAYOUT_FONT_UNAVAILABLE"), ("Libertinus Serif", "LAYOUT_GLYPH_MISSING")],
)
def test_no_substitutions_and_no_approximate_pass(name, reason):
    fs = facts(english(font=name))
    assert ceiling(fs) == Outcome.INDETERMINATE
    assert _result(fs).outcome == Outcome.PASS
    assert any(
        c.get("property") == "abstractPageCount"
        and c.get("sectionKey") == EN_AR
        and c["note"] == reason
        for c in fs["coverage"]
    )


def test_separate_bounded_abstract_does_not_depend_on_later_font():
    fs = facts(english() + p("Appendix", font="Unknown"))
    assert ceiling(fs) == Outcome.PASS
    assert not values(fs, "referencePageCount")
    assert all(
        "page" not in x["location"]
        for x in fs["facts"]
        if x["scope"].get("property") == "abstractPageCount"
    )


def test_renderer_failure_keeps_word_measurement(monkeypatch):
    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired("layout", 14)

    monkeypatch.setattr("app.docx.reference_layout.subprocess.run", timeout)
    fs = facts(english())
    assert ceiling(fs) == Outcome.INDETERMINATE
    assert _result(fs).outcome == Outcome.PASS


def test_indexes_are_distinct_even_with_cached_heading_and_deleted_contents():
    field = r'<w:p><w:fldSimple w:instr="TOC \c &quot;Figure&quot;"><w:r><w:t>Abstract</w:t></w:r></w:fldSimple></w:p>'
    deleted = r'<w:p><w:del><w:fldSimple w:instr="TOC \o &quot;1-3&quot;"/></w:del></w:p>'
    fs = facts(field + deleted + p("Chapter 1", HEADING) + p("Introduction", HEADING, "TOC2"))
    assert values(fs, "listOfFiguresPresent") == [True]
    assert values(fs, "listOfTablesPresent") == [False]
    assert values(fs, "tableOfContentsPresent") == [False]
    assert values(fs, "thesisHeadingCount") == ["1"]
    assert not values(fs, "abstractPresent")


@pytest.mark.parametrize(
    ("code", "kind"),
    [
        (r'TOC \o "1-3" \h \z \u', "CONTENTS"),
        (r'TOC \c "Figure"', "FIGURE"),
        (r'TOC \h \z \t "table;1"', "TABLE"),
        (r'TOC \t "جدوووووووووووول;1"', "TABLE"),
        (r'TOC \h \z \t "شكل;1"', "FIGURE"),
        (r'TOC \t "other,1"', "OTHER"),
        (r'TOC \c "Table" \o "1-3"', "MIXED"),
    ],
)
def test_index_switches(code, kind):
    assert index_kind(code) == kind


def table():
    return (
        '<w:tbl><w:tr><w:tc><w:tcPr><w:tcW w:type="dxa" w:w="3000"/></w:tcPr>'
        + p("Cell")
        + "</w:tc></w:tr></w:tbl>"
    )


@pytest.mark.parametrize(
    ("title", "caption", "same"),
    [("Chapter 3", "Table (3.1)", True), ("الفصل الثالث", "جدول (٢.١)", False)],
)
def test_table_positions_chapter_number_heading_and_structural_roles(title, caption, same):
    fs = facts(
        p(title, HEADING)
        + p("Confidential prose", style="BodyText")
        + p(caption, style="Caption")
        + table()
        + p("Source", style="Bibliography")
    )
    assert values(fs, "thesisHeadingCount") == ["1"]
    assert values(fs, "bodyStyleParagraphCount") == ["1"]
    assert values(fs, "bibliographyStyleParagraphCount") == ["1"]
    assert values(fs, "captionChapterMatches") == [same]
    assert values(fs, "captionPosition") == ["BEFORE"]
    assert values(fs, "referencePageCount") == ["1"]
    assert len(values(fs, "referenceStartPage")) == 5
    top = {
        x["location"]["nodeId"]: float(x["value"]["number"])
        for x in fs["facts"]
        if x["scope"].get("property") == "referenceTop"
    }
    assert top["main/body/p:1"] == 72
    assert top["main/body/p:3"] < next(y for k, y in top.items() if "tbl:" in k)


def test_shared_label_is_not_assigned_twice():
    fs = facts(table() + p("Table (2.1)", style="Caption") + table())
    assert not values(fs, "captionPosition")
    assert all(
        c["status"] == "UNAVAILABLE"
        for c in fs["coverage"]
        if c.get("property") == "captionPosition"
    )


def test_markup_looking_prose_is_data_not_a_program():
    fs = facts(p('#pagebreak() #panic("Confidential")') + p("Chapter 1", NEW + HEADING))
    assert values(fs, "referencePageCount") == ["2"]
    assert [
        x["value"]["number"]
        for x in fs["facts"]
        if x["scope"].get("property") == "referenceStartPage"
        and x["scope"]["elementType"] == "HEADING"
    ] == ["2"]


def test_index_link_evidence_does_not_store_or_trust_page_numbers():
    fs = facts(
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        '<w:r><w:instrText>TOC </w:instrText></w:r><w:r><w:instrText>\\o "1-3"</w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>'
        '<w:p><w:fldSimple w:instr="PAGEREF Confidential"><w:r><w:t>74</w:t></w:r></w:fldSimple>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'
    )
    assert values(fs, "indexLinkFieldCount") == ["1"]
    assert values(fs, "cachedIndexParagraphCount") == ["1"]
    assert not values(fs, "pageNumber")


@pytest.mark.parametrize(("sample", "props"), [("Sample", ""), ("عينة", RTL)])
@pytest.mark.parametrize("height", [16, 20, 24])
def test_exact_spacing_applies_to_each_line_even_between_paragraphs(sample, props, height):
    spacing = f'<w:spacing w:line="{height * 20}" w:lineRule="exact"/>'
    result = facts(p(sample, props + spacing) * 50)
    tops = {
        item["location"]["nodeId"]: float(item["value"]["number"])
        for item in result["facts"]
        if item["scope"].get("property") == "referenceTop"
    }
    assert tops["main/body/p:2"] - tops["main/body/p:1"] == pytest.approx(height, abs=0.01)
    assert values(result, "referencePageCount") == ["2"]
