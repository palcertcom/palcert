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
and style must exist. A calibration page checks bundled glyphs at the actual sizes.
For external faces, the isolated worker checks the requested code points
against the exact font and collection index using the pinned fontTools reader.
This also covers fonts whose missing-glyph outline is empty. This change ships no proprietary fonts. A deployment that
requires Times New Roman or Simplified Arabic needs licensed files in the
immutable image's `app/docx/reference-fonts` directory and a matching new
analyzer identity in both services. Never substitute another family to make
a page rule pass.

The profile supports explicit single-column geometry, resolved per-script
font runs, paragraph direction and spacing, first-line and hanging indents,
page and line breaks, next-page sections, and explicit table grids with
consistent cell widths. Reference line leading is
`(1.2 × line multiple − 0.75) × largest run size`. Tables use 3 pt insets and
0.5 pt borders. Page geometry, text and formatting must fit the bounded
profile. General Word compatibility is outside this definition.

## Template layout

A paragraph containing only a visible hard page break is a page separator.
An empty paragraph consumes a fixed box of 1.2 times the resolved paragraph
mark size times the line multiple. An unknown size blocks the measurement.
A single standalone inline drawing reserves its explicit extent at 12,700
EMU per point, including in a table cell with enough space. A drawing with
explicit `wrapNone` does not displace the body. Other wrapping modes and text
boxes can still prevent a full count. A legacy equation in its own run can
reserve space alongside text if the inline preview matches the object ID
and supplies both point dimensions. The worker never reads the embedded
binary or infers the mathematics. It rejects ambiguous positioning and
oversized previews. Only Word's note separators are exempt from the notes check.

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

## Table measurements

The grid accepts consistent absolute widths or percentages expressed in
fiftieths of one percent. Percentage totals allow one unit of rounding.
A complete unmerged row must determine the proportions. Every horizontal
span must match the combined columns it covers. Logical column order is
preserved for right-to-left grids. Vertical merges, unknown widths,
floating tables, cells too small for their drawings and widths beyond the
body remain unsupported for full pagination. No table is scaled to pass.

Explicit table look flags can activate first or last row and column emphasis
and row spacing. A corner gets one combined style layer. Paragraph,
character and direct formatting keep their precedence. Unsupported variants
keep the affected table checks partial.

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

The `tableWidths` array compares each preferred width with its section's
single-column body width in points. `DECLARED` is an absolute preference,
`PERCENT` is relative to the available body, and `GRID_HINT` is the stored
grid of an automatic table. A positive difference does not prove a printed
margin violation. The reference renderer does not resize the document.

### Testing an institution's fonts

Run a separate trial only with trusted, licensed files in a private local
directory. No service request or DOCX field can select this directory.

```sh
python -m app.docx.layout_preflight template.docx --font-dir /private/approved-fonts
```

The trial uses the candidate directory plus bundled faces. The flat directory
can contain up to 64 TTF, OTF or TTC files, 32 MiB per file, 128 MiB in total.
Symbolic links, unreadable files and duplicate variants are rejected.
Repeat with `--font-sha256` and the reported `fontTrial.sha256` to verify the
same file names and contents. The trial checks the digest again after
rendering. Its results stay separate from the installed profile's verdict.
A successful trial does not install fonts, change the cache identity or
qualify a document for approval. Keep licensed files out of version control.

An optional `--preview preview.pdf` measures a separate PDF with the isolated
PDF worker. It never opens the DOCX in office software, never generates a PDF,
and never transfers a PDF count to a DOCX rule. Even two identical PDF counts
cannot establish which fonts or source produced them. The supplied PDF can
be unrelated. The source DOCX is read again to check its digest before
returning. The command accepts local DOCX files up to 64 MiB.

## Regression evidence

The synthetic fixtures in
[the analyzer tests](../../services/document-engine/tests/docx/test_thesis_layout.py)
[template tests](../../services/document-engine/tests/docx/test_template_layout.py) and
[complex layout tests](../../services/document-engine/tests/docx/test_complex_layout.py)
cover both language orders, a 200-word abstract fitting one page and spanning
two, natural wrapping, explicit breaks, stale page hints, missing fonts and
glyphs, index switches, linked results, captions, table positions, reference
styles, concurrent analysis and source integrity. Run the document engine
tests and the contracts and web suites before proposing a release. No private
templates are committed.
