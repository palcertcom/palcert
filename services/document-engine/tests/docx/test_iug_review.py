"""Local citation checks use only synthetic packages and never authorize a grade."""

import json
import sys

import pytest

from app.docx import iug_review, layout_preflight
from app.docx.iug_citations import PROGRAMS, citation_profile
from tests.docx.builder import DocxBuilder, W, paragraph, settings_part
from tests.docx.test_citations import bibliography_field, citation_field, source, with_store

APA = ("الهندسة", "هندسة الحاسوب", "en")
EDU = ("التربية", "مناهج وطرق تدريس", "ar")
HUM = ("الآداب", "اللغة العربية", "ar")
HISTORY = ("الآداب", "التاريخ", "ar")
MATH = ("العلوم", "الرياضيات", "en")


def check(tmp_path, body, selection=APA, **options):
    path = tmp_path / "document.docx"
    data = DocxBuilder(body=body, **options).build()
    path.write_bytes(data)
    result = layout_preflight.inspect_template(path, citation=citation_profile(*selection))
    assert data == path.read_bytes()
    review = result["citationReview"]
    assert review["status"] == "REVIEW_REQUIRED" and review["compliance"] == "NOT_EVALUATED"
    return review


def test_guides_have_distinct_provenance_and_conflicts():
    admin, edu, hum = [citation_profile(*s) for s in (APA, EDU, HUM)]
    assert len({i["guideSha256"] for i in (admin, edu, hum)}) == 3
    assert "FIRST_CITATION_THREE_TO_FIVE_AUTHORS" in admin["conflicts"] == edu["conflicts"]
    assert "conflicts" not in hum and hum["arabicSort"] == "TITLE_THEN_AUTHOR"
    assert admin["arabicSort"] == edu["arabicSort"] == "AUTHOR_FAMILY"
    for faculty, program, languages, guide in PROGRAMS:
        for lang in languages:
            profile = citation_profile(faculty, program, lang)
            if guide.style == "CHICAGO":
                assert "guideSha256" not in profile
            else:
                assert len(profile["guideSha256"]) == 64
                assert profile["guideUrl"].startswith("https://research.iugaza.edu.ps/")


@pytest.mark.parametrize(
    "selection",
    [
        HISTORY,
        MATH,
        ("الاقتصاد والعلوم الإدارية", "دراسات إقليمية ودولية", "ar"),
        ("الآداب", "unknown", "en"),
        ("الهندسة", "هندسة الحاسوب", "ar"),
    ],
)
def test_unknown_does_not_infer_from_field_or_prose(tmp_path, selection):
    r = check(tmp_path, citation_field("hidden") + paragraph("(Stone, 2020)"), selection)
    assert "candidates" not in r and "sectionRestartSettings" not in r
    assert citation_profile(*selection)["reason"] in r["manualChecks"]
    assert r["word"]["nativeCitationCount"] == 1


def test_word_links_and_heuristics_are_separate_and_private(tmp_path):
    r = check(
        tmp_path,
        citation_field("PRIVATE", rendered="(Stone, 2020)")
        + citation_field("Unknown")
        + bibliography_field("Stone, M. (2020). PrivateTitleXYZ.", "Brown, D. (2021). Other."),
        **with_store(source("PRIVATE")),
    )
    assert r["word"]["nativeCitationCount"] == 2
    assert r["word"]["linkedCitationCount"] == r["word"]["unresolvedCitationCount"] == 1
    assert r["word"]["observedReferenceCount"] == 2
    assert "CHECK_WORD_SOURCE_LINKS" in r["manualChecks"]
    assert r["candidates"]["counts"]["SINGLE_AUTHOR_DATE_CANDIDATE"] == 1
    for word in ["PRIVATE", "Unknown", "Stone", "PrivateTitleXYZ", "Brown", "Other"]:
        assert word.lower() not in json.dumps(r).lower()


def test_duplicate_and_damaged_source_stores(tmp_path):
    duplicated = check(tmp_path, citation_field("tag"), **with_store(source("tag"), source("tag")))
    assert duplicated["word"]["ambiguousCitationCount"] == 1
    bad = with_store(source("x"))
    bad["raw_parts"]["customXml/item1.xml"] = b"<broken"
    r = check(tmp_path, citation_field("x"), **bad)
    assert "PARTIAL_NATIVE_EVIDENCE" in r["manualChecks"]
    assert not r["word"]["linkedCitationCount"]


def test_arabic_dates_suffixes_no_date_group_and_quotes(tmp_path):
    body = "".join(
        map(
            paragraph,
            [
                "«دراسة» (عمر، ٢٠٢٠م، أ، ص٥)",
                "قال عمر (٢٠٢٠م، ب)",
                "(بدر، د. ت.؛ ياسر، 2021م)",
                "“Quotation” (Stone, 2022)",
                "المصادر والمراجع",
                "أولاً: المراجع العربية",
                "بدر، س. (د. ت.). عنوان",
                "عمر، ق. (2020م، أ). عنوان",
                "عمر، ق. (2020م، ب). عنوان",
                "ثانيًا: المراجع الأجنبية",
                "Stone, M. (2022). PrivateTitleXYZ.",
                "الملاحق",
                "(Ghost, 2022)",
            ],
        )
    )
    r = check(tmp_path, body, EDU)["candidates"]
    assert r["authorDateCandidates"] == 5
    assert r["counts"]["SINGLE_AUTHOR_DATE_CANDIDATE"] == 4
    assert r["counts"]["NO_PARSED_REFERENCE_CANDIDATE"] == 1
    assert r["counts"]["QUOTATION_LOCATOR_REVIEW"] == 1
    assert "CHECK_AUTHOR_ORDER" not in r["counts"]


def test_multiauthor_and_ambiguous_years(tmp_path):
    body = "".join(
        map(
            paragraph,
            [
                "(Stone et al., 2020; Moss &amp; Tanner, 2021)",
                "Moss and Tanner (2021)",
                "References",
                "Moss, A. &amp; Tanner, K. (2021). Study.",
                "Stone, K. (2020). One.",
                "Stone, J. (2020). Two.",
            ],
        )
    )
    r = check(tmp_path, body)["candidates"]
    assert r["counts"]["MULTIPLE_REFERENCE_CANDIDATES"] == 1
    assert r["counts"]["SINGLE_AUTHOR_DATE_CANDIDATE"] == 2


def test_order_alignment_and_duplicate_section(tmp_path):
    body = (
        paragraph("References")
        + paragraph("Stone, M. (2020).", properties='<w:jc w:val="center"/>')
        + paragraph("Brown, M. (2021).", properties='<w:jc w:val="left"/>')
        + paragraph("المراجع العربية")
        + paragraph("بدر، ع. (٢٠٢٤).")
        + paragraph("مقدمة عامة")
    )
    counts = check(tmp_path, body)["candidates"]["counts"]
    for code in (
        "CHECK_AUTHOR_ORDER",
        "CHECK_FOREIGN_LEFT_ALIGNMENT",
        "ARABIC_AFTER_FOREIGN",
        "ARABIC_SECTION_AFTER_FOREIGN",
        "UNCLASSIFIED_REFERENCE_PARAGRAPH",
    ):
        assert counts[code] == 1


def test_humanities_arabic_title_numbering_and_quran(tmp_path):
    body = "".join(
        map(
            paragraph,
            [
                "(Stone, 2020)",
                "المراجع",
                "١- القرآن الكريم",
                "2- الزهر، مؤلف",
                "البحر، مؤلف",
                "3- ابن تيمية، مؤلف",
            ],
        )
    )
    r = check(tmp_path, body, HUM)
    assert r["candidates"]["authorDateCandidates"] is None
    counts = r["candidates"]["counts"]
    assert (
        counts["QURAN_NUMBERED"]
        == counts["CHECK_TITLE_ORDER"]
        == counts["CHECK_ARABIC_NUMBERING"]
        == 1
    )
    assert "NO_NATIVE_FOOTNOTES_OBSERVED" in r["manualChecks"]
    assert r["sectionRestartSettings"] == {"unknown": 1}


def restart(value):
    return f'<w:footnotePr><w:numRestart w:val="{value}"/></w:footnotePr>'


@pytest.mark.parametrize(
    "value,expected",
    [
        ("eachPage", "eachPage"),
        ("eachSect", "eachSect"),
        ("continuous", "continuous"),
        ("nonsense", "unknown"),
    ],
)
def test_section_override_and_no_page_claim(tmp_path, value, expected):
    body = (
        paragraph("One", properties=f"<w:sectPr>{restart(value)}</w:sectPr>")
        + paragraph("Two")
        + "<w:sectPr/>"
    )
    r = check(tmp_path, body, HUM, settings=settings_part(restart("eachPage")))
    assert r["sectionRestartSettings"] == (
        {"eachPage": 2} if value == "eachPage" else {"eachPage": 1, expected: 1}
    )
    assert ("CHECK_FOOTNOTE_RESTART" in r["manualChecks"]) == (value != "eachPage")
    assert "RENDERED_PAGE_SEQUENCE" in r["manualChecks"]


def test_notes_and_superscript_exclude_separators_and_hidden_markers(tmp_path):
    notes = f'<w:footnotes xmlns:w="{W}"><w:footnote w:type="separator" w:id="-1">{paragraph("ص١")}</w:footnote><w:footnote w:id="7">{paragraph("المرجع السابق ٤/٢٠")}{citation_field("Secret")}</w:footnote></w:footnotes>'
    end = (
        f'<w:endnotes xmlns:w="{W}"><w:endnote w:id="1">{paragraph("End")}</w:endnote></w:endnotes>'
    )
    marker = '<w:p><w:r><w:t>(</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:footnoteReference w:id="7"/></w:r><w:r><w:t>)</w:t></w:r><w:r><w:footnoteReference w:id="9"/></w:r><w:r><w:rPr><w:vanish/></w:rPr><w:footnoteReference w:id="99"/></w:r></w:p>'
    r = check(tmp_path, marker, HUM, footnotes=notes, endnotes=end, **with_store(source("Secret")))
    assert r["notes"] == {
        "footnotes": 1,
        "endnotes": 1,
        "nonemptyParagraphs": 2,
        "locatorCandidates": 1,
        "repeatedSourceCandidates": 1,
    }
    assert r["footnoteMarkers"] == {
        "markers": 2,
        "superscript": 1,
        "adjacentParentheses": 1,
        "missingOrAmbiguousTarget": 1,
    }
    assert "CHECK_MARKER_TARGET" in r["manualChecks"]
    assert r["word"]["citationStories"] == {"FOOTNOTE": 1}
    assert "Secret" not in json.dumps(r)


def test_limits_and_hidden_text(tmp_path, monkeypatch):
    monkeypatch.setattr(iug_review, "_LIMIT", 35)
    body = (
        paragraph("(Hidden, 2020)", run_properties="<w:vanish/>")
        + paragraph("x" * 4100)
        + paragraph("(Stone, 2020)") * 40
        + paragraph("References")
        + paragraph("Unknown") * 38
    )
    r = check(tmp_path, body)["candidates"]
    assert len(r["examples"]) == 32 and r["examples"][0]["mainParagraph"] == 3
    assert r["counts"]["LONG_PARAGRAPH_SKIPPED"] == 1
    assert r["counts"]["CANDIDATE_LIMIT"] == 5 and r["counts"]["REFERENCE_LIMIT"] == 3


def test_cli_default_unchanged_and_repeatable(tmp_path, monkeypatch, capsys):
    path = tmp_path / "input.docx"
    path.write_bytes(DocxBuilder(body=paragraph("References")).build())
    args = ["preflight", str(path)]
    monkeypatch.setattr(sys, "argv", args)
    layout_preflight.main()
    baseline = json.loads(capsys.readouterr().out)
    args.extend(["--iug-citation", *HUM])
    layout_preflight.main()
    first = capsys.readouterr().out
    layout_preflight.main()
    assert first == capsys.readouterr().out
    output = json.loads(first)
    assert output.pop("citationReview")["guide"] == output.pop("citationProfile")["guide"]
    assert output == baseline


def chicago_cli(tmp_path, monkeypatch, capsys, body, focus=None, selection=HISTORY, **parts):
    path = tmp_path / "example.docx"
    path.write_bytes(DocxBuilder(body=body, **parts).build())
    args = ["preflight", str(path), "--iug-citation", *selection]
    if focus:
        args.extend(["--chicago-system", focus])
    monkeypatch.setattr(sys, "argv", args)
    layout_preflight.main()
    output = json.loads(capsys.readouterr().out)
    assert output["citationProfile"]["reason"] == "CHICAGO_VARIANT"
    assert "CHICAGO_VARIANT" in output["citationReview"]["manualChecks"]
    report = output["citationReview"]["chicago"]
    assert report["exampleEdition"] == 18 and report["programEdition"] is None
    assert report["reviewSystem"] == focus
    return report


@pytest.mark.parametrize(
    "selection", [HISTORY, ("الاقتصاد والعلوم الإدارية", "دراسات إقليمية ودولية", "ar")]
)
def test_chicago_author_date_and_apa_comma(tmp_path, monkeypatch, capsys, selection):
    body = "".join(
        map(
            paragraph,
            [
                "(Zinn 2021, 43–45; Jones 2020)",
                "(صالح ٢٠٢٤، ٥)",
                "(Jones, 2020)",
                "(Sample Archive n.d.)",
                "References",
                "Zinn, Lynn. 2021. Books.",
                "Jones, Sam. 2020. Work.",
                "صالح، عمر. ٢٠٢٤. عنوان.",
                "Sample Archive. n.d. Index. Accessed July 1, 2020.",
            ],
        )
    )
    r = chicago_cli(tmp_path, monkeypatch, capsys, body, "author-date", selection)
    c = r["observations"]["counts"]
    assert c["SINGLE_AUTHOR_DATE_CANDIDATE"] == 4
    assert c["COMMA_BEFORE_YEAR_REVIEW"] == 1 and c["CHECK_AUTHOR_ORDER"] == 1
    assert r["manualChecks"] == ["CONFIRM_PROGRAM_SYSTEM_AND_EDITION"]
    assert "Zinn" not in json.dumps(r)


def test_chicago_both_note_stories_and_mixed_patterns(tmp_path, monkeypatch, capsys):
    foot = f'<w:footnotes xmlns:w="{W}"><w:footnote w:id="1">{paragraph("Lynn Zinn, Books (House, 2021), 44.")}</w:footnote></w:footnotes>'
    end = f'<w:endnotes xmlns:w="{W}"><w:endnote w:id="8">{paragraph("Zinn, Books, 61–63.")}</w:endnote></w:endnotes>'
    body = (
        '<w:p><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr><w:endnoteReference w:id="8"/></w:r></w:p>'
        + paragraph("(Zinn 2021)")
        + paragraph("Bibliography")
        + paragraph("Zinn, Lynn. Books. House, 2021.")
    )
    r = chicago_cli(
        tmp_path, monkeypatch, capsys, body, "notes-bibliography", footnotes=foot, endnotes=end
    )
    assert r["observations"]["counts"]["BIBLIOGRAPHY_ENTRY"] == 1
    assert r["noteStories"]["ENDNOTE"]["markers"] == {"markers": 1, "superscript": 1}
    assert r["noteStories"]["FOOTNOTE"]["paragraphs"]["fullNoteCandidates"] == 1
    assert r["noteStories"]["ENDNOTE"]["paragraphs"]["shortNoteCandidates"] == 1
    assert (
        "BOTH_PATTERNS_OBSERVED" in r["manualChecks"] and "CHECK_SUPERSCRIPT" in r["manualChecks"]
    )
    assert "CHECK_NOTE_TARGET" not in r["manualChecks"]


@pytest.mark.parametrize("focus", [None, "notes-bibliography", "author-date"])
def test_chicago_no_assigned_variant_when_evidence_missing(tmp_path, monkeypatch, capsys, focus):
    r = chicago_cli(tmp_path, monkeypatch, capsys, paragraph("Body"), focus)
    if focus == "author-date":
        assert "NO_PARSED_AUTHOR_DATE_ENTRIES" in r["manualChecks"]
    elif focus == "notes-bibliography":
        assert "NO_PARSED_NOTE_CITATIONS" in r["manualChecks"]
    else:
        assert r["manualChecks"] == ["CONFIRM_PROGRAM_SYSTEM_AND_EDITION"]


@pytest.mark.parametrize("selection", [APA, HUM, MATH, ("الآداب", "التاريخ", "en")])
def test_chicago_only_for_listed_program(tmp_path, monkeypatch, capsys, selection):
    with pytest.raises(SystemExit) as exc:
        chicago_cli(tmp_path, monkeypatch, capsys, paragraph("Body"), "author-date", selection)
    assert exc.value.code == 2


def test_template_index_boundary_alignment_and_hanging_indent(tmp_path):
    body = (
        paragraph("المصادر والمراجع")
        + paragraph("نادر، ز. (2020). مثال.", properties='<w:ind w:hanging="357"/>')
        + paragraph("Stone, J. (2021). Title.", properties='<w:ind w:hanging="720"/>')
        + paragraph("الفهارس العامة")
        + paragraph("مثل فهرس الآيات، والأحاديث")
    )
    counts = check(tmp_path, body, HUM)["candidates"]["counts"]
    assert counts["REFERENCE_PARAGRAPHS_SCANNED"] == counts["PARENTHESIZED_YEAR_ENTRY_REVIEW"] == 2
    assert counts["HANGING_INDENT_063_CM"] == counts["CHECK_HANGING_INDENT"] == 1
    assert "ARABIC_AFTER_FOREIGN" not in counts
    chicago = check(tmp_path, body, HISTORY)["chicago"]["observations"]["counts"]
    assert chicago["PARENTHESIZED_YEAR_ENTRY_REVIEW"] == 2
    assert "BIBLIOGRAPHY_ENTRY" not in chicago


def test_bracket_shapes_do_not_create_author_date_or_source_links(tmp_path):
    r = check(tmp_path, paragraph("[النساء: ٥٥] [كتاب تجريبي ١/٢٣: ٤] [1]"), EDU)
    assert r["candidates"]["counts"] == {"VERSE_FORMAT_CANDIDATE": 1, "HADITH_FORMAT_CANDIDATE": 1}
    assert r["word"]["linkedCitationCount"] == r["candidates"]["authorDateCandidates"] == 0
