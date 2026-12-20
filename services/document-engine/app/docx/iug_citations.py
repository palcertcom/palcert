"""IUG graduate template directory. Explicit operator selection, never evidence of compliance."""

from __future__ import annotations

from typing import Any, NamedTuple

DIRECTORY = "https://research.iugaza.edu.ps/قوالب-وطرق-التوثيق-المعتمدة/"


class Guide(NamedTuple):
    style: str | None
    reference: str
    pending: str | None = None


# Distinct links for Education and the two Chicago programs. Never dereference
# shortened links or infer a style from a shared download target.
APA = Guide("APA_7", "admin-3.docx")
EDUCATION = Guide("APA_7", "edu-2.docx")
HUMANITIES = Guide("IUG_HUMANITIES_SHARIA_ISLAMIC", "IUG_HUMANITIES")
HISTORY = Guide("CHICAGO", "IUG_HISTORY", "CHICAGO_VARIANT")
REGIONAL = Guide("CHICAGO", "IUG_REGIONAL_STUDIES", "CHICAGO_VARIANT")
MATH = Guide(None, "IUG_MATH_LATEX", "BIBLIOGRAPHY_STYLE")

# Official Word downloads behind the directory, checked separately on 2026-12-20.
# Local review never fetches a URL or trusts a document-supplied guide.
_UPLOADS = "https://research.iugaza.edu.ps/wp-content/uploads/"
GUIDES = {
    APA.reference: (
        _UPLOADS + "2021/12/admin-3.docx",
        "c79ae1c90da2f730562ba3a7ffbf2b01684d306f4e87c3b6463e70c20ecc80ae",
    ),
    EDUCATION.reference: (
        _UPLOADS + "2021/12/edu-2.docx",
        "018f8e1919f4514ade60e9bbd6b76aee2583668b8f3d831a8b1a12de2d2dde18",
    ),
    HUMANITIES.reference: (
        _UPLOADS + "2022/01/طريقة-التوثيق-الجديد-للتخصصات-الانسانية-والشرعية-والإسلامية.docx",
        "ca2d57f645258360c0319c2282f7b0816896871a3b14b015a33330414001bdd1",
    ),
}

AR = ("ar",)
EN = ("en",)
BOTH = ("ar", "en")

# Faculty, program, listed thesis templates, citation guide. The first directory
# row lists four distinct programs. Preserve source spellings for exact lookup.
PROGRAMS: tuple[tuple[str, str, tuple[str, ...], Guide], ...] = (
    ("الشريعة والقانون", "الفقه والتشريع", AR, HUMANITIES),
    ("الشريعة والقانون", "الفقه المقارن", AR, HUMANITIES),
    ("الشريعة والقانون", "أصول الفقه", AR, HUMANITIES),
    ("الشريعة والقانون", "فقه القضاء", AR, HUMANITIES),
    ("الشريعة والقانون", "القانون العالم", AR, HUMANITIES),
    ("أصول الدين", "التفسير وعلوم القرآن", AR, HUMANITIES),
    ("أصول الدين", "الحديث الشريف وعلومه", AR, HUMANITIES),
    ("أصول الدين", "العقيدة الإسلامية", AR, HUMANITIES),
    ("الآداب", "اللغة العربية", AR, HUMANITIES),
    ("الآداب", "التاريخ", AR, HISTORY),
    ("الآداب", "الجغرافيا", AR, APA),
    ("الآداب", "الصحافة", AR, APA),
    ("الآداب", "اللغة الانجليزية", EN, APA),
    ("الآداب", "الخدمة الاجتماعية", AR, APA),
    ("الدراسات العليا", "إدارة الأزمات والكوارث", BOTH, APA),
    ("العلوم الصحية", "العلوم الطبية والمخبرية", BOTH, APA),
    ("العلوم الصحية", "مكافحة العدوى", BOTH, APA),
    ("التربية", "مناهج وطرق تدريس", BOTH, EDUCATION),
    ("التربية", "أصول التربية", AR, EDUCATION),
    ("التربية", "علم النفس- صحة نفسية ومجتمعية", AR, EDUCATION),
    ("التربية", "التعليم في الطفولة", AR, EDUCATION),
    ("الاقتصاد والعلوم الإدارية", "إدارة الأعمال", BOTH, APA),
    ("الاقتصاد والعلوم الإدارية", "اقتصاديات التنمية", BOTH, APA),
    ("الاقتصاد والعلوم الإدارية", "دراسات إقليمية ودولية", AR, REGIONAL),
    ("الاقتصاد والعلوم الإدارية", "المحاسبة والتمويل", BOTH, APA),
    ("الاقتصاد والعلوم الإدارية", "الإدارة الصحية", BOTH, APA),
    ("العلوم", "الرياضيات", (), MATH),
    ("العلوم", "الفيزياء", EN, APA),
    ("العلوم", "الكيمياء", EN, APA),
    ("العلوم", "العلوم الحياتية", EN, APA),
    ("العلوم", "التكنولوجيا الحيوية", EN, APA),
    ("العلوم", "العلوم البيئية", EN, APA),
    ("الهندسة", "الهندسة المدنية", EN, APA),
    ("الهندسة", "الهندسة المعمارية", BOTH, APA),
    ("الهندسة", "هندسة الحاسوب", EN, APA),
    ("الهندسة", "الهندسة الكهربائية", EN, APA),
    ("الهندسة", "مايكروتنكس", BOTH, APA),
    ("الهندسة", "الجيوماتكس", BOTH, APA),
    ("الهندسة", "هندسة المياه والبيئة", EN, APA),
    ("تكنولوجيا المعلومات", "تكنولوجيا المعلومات", EN, APA),
    ("التمريض", "الصحة النفسية المجتمعية التمريضي", BOTH, APA),
    ("التمريض", "تمريض العناية الحثيثة", BOTH, APA),
)


def _label(text: str) -> str:
    return " ".join(text.split())


def citation_profile(faculty: str, program: str, language: str) -> dict[str, Any]:
    """Resolve the expected guide only for an explicitly listed combination."""
    unit = _label(faculty).removeprefix("كلية ")
    name = _label(program)
    if unit == "الشريعة والقانون" and name == "القانون العام":
        name = "القانون العالم"  # Printed in the directory.
    if unit == "الآداب" and name == "اللغة الإنجليزية":
        name = "اللغة الانجليزية"
    lang = language.strip().lower()
    result: dict[str, Any] = {
        "directory": DIRECTORY,
        "directoryDate": "2026-12-20",
        "docxEvidence": False,
        "compliance": "NOT_EVALUATED",
        "expectedStyle": None,
        "status": "REVIEW_REQUIRED",
    }
    matches = [(langs, guide) for f, p, langs, guide in PROGRAMS if (f, p) == (unit, name)]
    if len(matches) != 1:
        return {**result, "reason": "UNRESOLVED_PROGRAM"}
    languages, guide = matches[0]
    result.update(faculty=unit, program=name, listedTemplates=list(languages))
    if guide == MATH:
        # The Arabic front matter does not establish the language of the thesis.
        result.update(
            workflow="LATEX", frontMatter=["COVER", "DECLARATION", "APPROVAL", "ARABIC_ABSTRACT"]
        )
    elif lang not in languages:
        return {**result, "reason": "UNLISTED_TEMPLATE"}
    else:
        result["templateLanguage"] = lang
    result.update(expectedStyle=guide.style, guide=guide.reference)
    if guide.style == "CHICAGO":
        result.update(
            examples="https://www.scribbr.com/chicago-style/citation-examples/",
            manual="https://www.chicagomanualofstyle.org/tools_citationguide.html",
        )
    if guide.pending:
        return {**result, "reason": guide.pending}
    url, digest = GUIDES[guide.reference]
    result.update(guideUrl=url, guideSha256=digest)
    if guide == HUMANITIES:
        result.update(
            citationSystem="FOOTNOTES",
            arabicSort="TITLE_THEN_AUTHOR",
            footnoteRestart="eachPage",
        )
    else:
        result.update(
            citationSystem="AUTHOR_DATE",
            arabicSort="AUTHOR_FAMILY",
            conflicts=["FIRST_CITATION_THREE_TO_FIVE_AUTHORS", "BLOCK_QUOTATION_FORMAT"],
        )
    return {**result, "status": "GUIDE_IDENTIFIED"}
