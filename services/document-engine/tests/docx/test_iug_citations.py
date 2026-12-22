"""Program selection must not supply document evidence or change layout review."""

import json
import sys
from collections import Counter

import pytest

from app.docx import layout_preflight as cli
from app.docx.iug_citations import PROGRAMS, citation_profile


def test_directory_is_unambiguous_and_no_unlisted_template_gets_a_style():
    assert len({(f, p) for f, p, _, _ in PROGRAMS}) == len(PROGRAMS) == 42
    assert Counter(g.style for _, _, _, g in PROGRAMS) == {
        "APA_7": 30,
        "CHICAGO": 2,
        "IUG_HUMANITIES_SHARIA_ISLAMIC": 9,
        None: 1,
    }
    assert sum(len(langs) for _, _, langs, _ in PROGRAMS) == 54
    for faculty, program, languages, guide in PROGRAMS:
        for lang in ("ar", "en", "", "fr"):
            result = citation_profile(faculty, program, lang)
            assert result["docxEvidence"] is False
            assert result["compliance"] == "NOT_EVALUATED"
            if lang in languages:
                assert result["expectedStyle"] == guide.style
                assert result["templateLanguage"] == lang
                assert result["guide"] == guide.reference
            else:
                assert result["expectedStyle"] is None
                assert result["status"] == "REVIEW_REQUIRED"


@pytest.mark.parametrize(
    ("program", "style", "guide"),
    [
        ("اللغة العربية", "IUG_HUMANITIES_SHARIA_ISLAMIC", "IUG_HUMANITIES"),
        ("التاريخ", "CHICAGO", "IUG_HISTORY"),
        ("الجغرافيا", "APA_7", "admin-3.docx"),
    ],
)
def test_same_faculty_and_language_distinct_guides(program, style, guide):
    result = citation_profile("كلية الآداب", program, "ar")
    assert result["expectedStyle"] == style and result["guide"] == guide
    assert result["status"] == ("GUIDE_IDENTIFIED" if style != "CHICAGO" else "REVIEW_REQUIRED")


def test_no_inferred_chicago_variant_or_edition():
    result = citation_profile("الاقتصاد والعلوم الإدارية", "دراسات إقليمية ودولية", "ar")
    assert result["guide"] == "IUG_REGIONAL_STUDIES"
    assert result["expectedStyle"] == "CHICAGO"
    assert result["reason"] == "CHICAGO_VARIANT"
    assert citation_profile("الآداب", "التاريخ", "ar")["reason"] == "CHICAGO_VARIANT"


@pytest.mark.parametrize("lang", ["ar", "en"])
def test_bilingual_templates_keep_faculty_specific_apa_guide(lang):
    edu = citation_profile("كلية التربية", "مناهج وطرق تدريس", lang)
    eng = citation_profile("الهندسة", "الهندسة المعمارية", lang)
    assert edu["expectedStyle"] == eng["expectedStyle"] == "APA_7"
    assert edu["guide"] == "edu-2.docx" and eng["guide"] == "admin-3.docx"


def test_math_has_front_matter_but_no_citation_style():
    result = citation_profile("كلية العلوم", "الرياضيات", "en")
    assert result["workflow"] == "LATEX"
    assert "ARABIC_ABSTRACT" in result["frontMatter"]
    assert result["reason"] == "BIBLIOGRAPHY_STYLE"
    assert result["expectedStyle"] is None and "templateLanguage" not in result


def test_explicit_aliases_only():
    assert (
        citation_profile("الشريعة والقانون", "القانون العام", "ar")["citationSystem"] == "FOOTNOTES"
    )
    assert citation_profile("الآداب", "اللغة الإنجليزية", "EN")["expectedStyle"] == "APA_7"
    for faculty, program in [("الآداب", ""), ("الهندسة", "التاريخ"), ("", "الصحافة")]:
        result = citation_profile(faculty, program, "ar")
        assert result["reason"] == "UNRESOLVED_PROGRAM"
        assert result["expectedStyle"] is None and "guide" not in result
    assert citation_profile("الهندسة", "هندسة الحاسوب", "ar")["reason"] == "UNLISTED_TEMPLATE"


def test_preflight_opt_in_leaves_measurements_untouched(monkeypatch, capsys):
    args = ["preflight", "template.docx"]
    monkeypatch.setattr(sys, "argv", args)
    monkeypatch.setattr(cli, "inspect_template", lambda *a, **kw: {"pages": 3})
    cli.main()
    original = json.loads(capsys.readouterr().out)
    assert original == {"pages": 3}
    args.extend(["--iug-citation", "كلية الهندسة", "هندسة الحاسوب", "en"])
    cli.main()
    result = json.loads(capsys.readouterr().out)
    assert result.pop("citationProfile")["expectedStyle"] == "APA_7"
    assert result == original
