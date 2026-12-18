# Thesis structure and reference pagination

DOCX analyzer 8 adds direct measurements to the [abstract](thesis-abstracts.md)
and [academic standard](academic-standards.md) workflows. The analyzer and
API cache identity move together. Reanalyze old submissions to collect this
evidence. Existing published standards, source files, and stored reports stay
unchanged.

## Configure a standard

1. Open a draft in the organization and choose a deterministic rule with
   automatic changes disabled.
2. For each bilingual abstract choose **Section**, select its language pair
   and **Set maximum reference pages**, then enter the institution's ceiling.
   The English abstract of an Arabic thesis uses `THESIS_AR_ABSTRACT_EN`.
   The Arabic abstract of an English thesis uses `THESIS_EN_ABSTRACT_AR`.
   Set word and presence rules separately.
3. For structure select **Document** or **Element** and pick a measurement
   from **Structure and reference layout (DOCX)**. Compare flags to boolean
   values. Choose the heading level when appropriate. The standard owns all
   thresholds.

For example, a one-page rule fragment for the English abstract of an Arabic
thesis can be expressed as follows.

```json
{
  "scope": {
    "kind": "SECTION",
    "sectionKey": "THESIS_AR_ABSTRACT_EN",
    "property": "abstractPageCount"
  },
  "evaluationMode": "DETERMINISTIC",
  "autofix": "NONE",
  "operator": "LESS_THAN_OR_EQUAL",
  "expected": { "type": "NUMBER", "number": 1 },
  "unit": "PAGES"
}
```

## Evidence and interpretation

| Scope                       | Property                                                                | Evidence                                                                                                                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document                    | `tableOfContentsPresent`, `listOfTablesPresent`, `listOfFiguresPresent` | Main-story Word index instructions distinguished by switches and styles. A figures-only list cannot prove contents.                                                                                                             |
| Document                    | `indexLinkFieldCount`, `cachedIndexParagraphCount`                      | Counts nested PAGEREF or HYPERLINK instructions and visible result paragraphs. These counts do not verify bookmark destinations or the currency of printed numbers.                                                             |
| Document                    | `thesisHeadingCount`                                                    | Visible outline headings outside tables and indexes.                                                                                                                                                                            |
| Document                    | `bodyStyleParagraphCount`, `bibliographyStyleParagraphCount`            | Counts explicit BodyText, BodyFirst, BodyTextIndent or Bibliography style IDs outside tables and indexes. These counts describe markup, not scholarly completeness.                                                             |
| Table, figure               | `captionPosition`, `captionChapterMatches`                              | BEFORE or AFTER in document order for an unambiguous adjacent caption. Compares its printed chapter prefix with an explicit level-one chapter heading. A floating drawing's visual position cannot be inferred from its anchor. |
| Document                    | `referencePageCount`                                                    | Physical page count of the complete reference layout.                                                                                                                                                                           |
| Paragraph, heading, caption | `referenceStartPage`, `referenceEndPage`, `referenceTop`                | Inclusive physical pages and first marker's vertical position in points, rounded to 0.001 pt.                                                                                                                                   |
| Section                     | `abstractPageCount`                                                     | Inclusive span from the title to the last visible paragraph before the next verified section. A missing or ambiguous abstract supplies no numeric result.                                                                       |

## Rendering contract

REFERENCE_V1 is a reproducible PalCert rendering. Word and PDF can paginate
differently. The ordinary OOXML page count and page number remain unavailable.
Saved application statistics, cached page fields and last-rendered breaks never
become measured physical pages.

The analyzer hashes the incoming bytes before parsing and checks them again
before returning. A bounded child process receives final-view paragraphs as
JSON through a pipe. Only a fixed local Typst program is compiled. The program
takes text as data, runs no manuscript code and never opens the original
package. Temporary SVG pages and calibration glyphs remain in memory. Only
coordinates or a reason code return. The API adds no manuscript excerpts to
the new facts and never updates fields or writes a Word document.

The pinned Typst wheel supplies the default fonts, including DejaVu Sans Mono.
Host font discovery and automatic fallback are disabled. Each family, weight
and style must exist. A separate calibration page checks missing glyphs at
the actual sizes. This change ships no proprietary fonts. A deployment that
requires Times New Roman or Simplified Arabic needs licensed files in the
immutable image's `app/docx/reference-fonts` directory and a matching new
analyzer identity in both services. Never substitute another family to make
a page rule pass.

The profile supports explicit single-column geometry, resolved per-script
font runs, paragraph direction and spacing, first-line and hanging indents,
page and line breaks, next-page sections, and simple rectangular tables with
consistent explicit cell widths. Reference line leading is
`(1.2 × line multiple − 0.75) × largest run size`. Tables use 3 pt insets and
0.5 pt borders. Page geometry, text and formatting must fit the bounded
profile. General Word compatibility is outside this definition.

## Template layout

A paragraph containing only a visible hard page break is a page separator.
An empty paragraph consumes a fixed box of 1.2 times the resolved paragraph
mark size times the line multiple. An unknown size blocks the measurement.
A single standalone inline drawing reserves its explicit extent at 12,700
EMU per point. No media is decoded. Text mixed with pictures, floating
drawings, equations, text boxes, unsupported tables and headers can prevent
a full count. Only Word's note separators are exempt from the notes check.

The body rectangle excludes the reserved bottom margin. It can accommodate
a short PAGE footer or an empty footer with at least 36 pt between the footer
distance and the bottom margin. The profile does not render the footer or
certify its printed value. Missing references and nontrivial footer content
block this profile.

An abstract can be measured on its own if both edges are forced by
`pageBreakBefore` or a dedicated page separator. The separator closing the
interval is outside the measurement. Anchors and equations must have known
owners outside the interval, and a conditional table elsewhere cannot
supply or change the abstract's formatting. The coverage note marks this
result relative. No absolute positions are emitted for it. Template prompts
do not qualify as completed abstracts. An unavailable rendering, unsupported
glyph, timeout or ambiguous boundary leaves affected rules INDETERMINATE.
Independent checks continue without asking for a human verdict.

## Read-only template diagnostics

From `services/document-engine`, run the following command on a local
template in the installed engine environment.

```sh
python -m app.docx.layout_preflight template.docx
```

This reports the source digest, layout result, structure counts, warning
codes and missing font variants. Add `--font-names` locally for up to 64 missing
family, weight and style combinations. Treat that metadata as private. The
inventory checks availability across visible runs, including other stories.
A complete inventory alone cannot establish glyph coverage or pagination.

An optional `--preview preview.pdf` measures a separate PDF with the isolated
PDF worker. It never opens the DOCX in office software, never generates a PDF,
and never transfers a PDF count to a DOCX rule. Even two identical PDF counts
cannot establish which fonts or source produced them. The supplied PDF can
be unrelated. The source DOCX is read again to check its digest before
returning. The command accepts local DOCX files up to 64 MiB.

## Regression evidence

The synthetic fixtures in
[the analyzer tests](../../services/document-engine/tests/docx/test_thesis_layout.py)
and [template tests](../../services/document-engine/tests/docx/test_template_layout.py)
cover both language orders, a 200-word abstract fitting one page and spanning
two, natural wrapping, explicit breaks, stale page hints, missing fonts and
glyphs, index switches, linked results, captions, table positions, reference
styles, concurrent analysis and source integrity. Run the document engine
tests and the contracts and web suites before proposing a release. No private
templates are committed.
