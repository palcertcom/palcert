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
explicit `wrapNone` does not displace the body. A legacy equation in its own run can
reserve space alongside text if the inline preview matches the object ID
and supplies both point dimensions. The worker never reads the embedded
binary or infers the mathematics. It rejects ambiguous positioning and
oversized previews. Only Word's note separators are exempt from the notes check.

### Drawing placement

A fixed text box must belong to a visible main-story anchor. The walker follows
the same compatibility branch for the box and its drawing. An equivalent VML
fallback contributes no extra paragraphs. Conflicting alternatives, orphaned
content, linked boxes, rotation and automatic resizing prevent certification.
Fixed horizontal boxes use the declared insets and a separate clipped flow.
Their fonts and glyphs are checked. They contribute no body paragraph markers.
A reference page count does not certify that every box is free of clipping.

The worker accepts up to 64 supported anchors with explicit column and
paragraph offsets. For square wrapping it combines the extent, effect bounds
and text distances with measured paragraph coordinates. Blank spacers can
clear a logo. An image on a dedicated page separator reserves its height.
Text fully alongside an exclusion can flow in one unambiguous corridor.
The worker recomputes indents from the originals for at most four passes.
A split across the exclusion boundary, competing left and right corridors,
an intersecting table or unstable pagination leaves the count unavailable.

### Paragraphs and lists

The profile accepts leading and trailing hard page breaks, explicit exact
and minimum line spacing within the reference limits, and blank paragraph
marks down to 1 pt. For horizontal tabs the renderer measures successive
text fragments with the specified faces, explicit stops and the document's
default interval. Unsupported stops and mixed tab and manual line breaks
prevent a count. Single-level decimal, Latin letter and single-character
bullet labels use their own resolved font and numbering instance. The
font inventory includes those labels even if the body never uses that face.
Labels exist only in the temporary layout input. The engine neither writes
them into the document nor exposes them in a report.

### Independent pagination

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
floating tables and cells too small for their drawings remain unsupported.
A table or standalone picture may use the page margins if its declared width,
alignment and offset keep it within the physical sheet. The engine preserves
the declared width and rejects an off-sheet placement.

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

### English thesis PDF formatting only

For the English IUG template, run this read-only command from
`services/document-engine` with the same pinned dependencies as the PDF worker.

```sh
python -m app.pdf.formatting input.pdf > layout.json
```

The command uses the isolated worker and verifies the source digest before
parsing and again after the worker returns. Its result has a distinct profile,
`IUG_EN_PDF_LAYOUT_V1`. It cannot be stored as a general PDF analysis artifact
or override a published rule. The existing general analysis endpoint and
cache remain unchanged. Do not pass layout-only submissions through citation
analysis. The layout path never calls the metadata, citation or bibliography
parsers. It emits structural identifiers and measurements, never prose,
authors, reference values, file names or link URLs. Technical inventory counts
remain separate from layout findings.

- Use an upright, zero-origin PDF with legible footer numbers and direct
  internal index links. Unsupported geometry, uncertain index rows, missing
  evidence and pages with only a footer remain separate diagnostics. The
  numbering policy below determines the body start. Front matter has no
  body-margin verdict.
- Measure A4 within half a point. Render at 144 dpi in grayscale without
  annotations and count ink below 196. The bottom 75 points are reserved for
  an independently readable footer. For a single isolated decimal text
  rectangle near the horizontal center that crosses or sits just above that
  boundary, extend the band to 88 pt. Compare other ink to a 35 mm left
  and 30 mm top, right and bottom inset. Allow 0.5 mm plus one pixel of
  sampling uncertainty. Flag a footer offset above 1 mm from the text area's
  center. These are screening tolerances, not institutional policy. There is
  no inference of Word margins, tabs, fields or paragraph styles.
- Match printed dot-leader numbers to the destination page's resolved number.
  A figure or table mismatch also requires the corresponding unique, numbered
  caption on that destination. A wrapped row needs one annotation per line
  and the same destination on all fragments. Without a dot leader, accept a
  table or figure suffix only on a positive caption and page match.
  A discrepancy with an inferred contents number produces INDEX_PAGE.
  Direct contents discrepancies retain the existing conservative verdict.
  Measure the size of a uniquely located caption marker against 12 pt with
  a 0.1 pt tolerance. Do not apply a body font rule to every text object.
- Walk pages up to the PDF worker limits. In a section headed References or
  Bibliography, count geometric lines starting near the left edge per page
  until an appendix heading. This is a hanging-layout diagnostic. It does
  not segment, match, verify or assess reference entries, even on long PDFs.

#### Logical page numbers for the English layout profile

The caller selects a trusted policy for the organization, document standard
and version before starting the isolated worker. Pass the validated
`NumberingPolicy` to `run_isolated(..., iug_en_formatting=True, numbering=policy)`
or use `--numbering-policy /private/selected-policy.json` in the command above.
Never load this from a submitted PDF. There is no process-global selector.
The built-in policy for this local English IUG command is

```json
{
  "organization": "IUG",
  "standard": "EN_THESIS",
  "version": "1",
  "first_number": 1,
  "count_dividers": true,
  "start_after_roman": true,
  "max_gap": 1
}
```

A unique printed first number normally starts the decimal sequence. When
permitted, a short Chapter 1 / Introduction divider with no printed number
can start it after two consecutive Roman labels and before two unique
decimal footers at the required offsets. Other gaps need two unique
printed anchors in the same uninterrupted sequence. A conflicting label,
a duplicate candidate or unsupported geometry prevents bridging the gap.
An uncounted divider is skipped when calculating positions and cannot
serve as an anchor. Set max_gap to 0 to disable inference or 1–8 to bound
the number of missing labels between printed anchors.

The input to inference excludes all index values. The report keeps
`footer` and the measurement's `number` null on unprinted pages. Each
index result separates `resolvedNumber`, `numberStatus`, `numberSource`
and the physical `anchors` from its broader caption-aware status.
Insufficient evidence yields UNRESOLVED for the number comparison.
No field, printed footer or PDF byte is modified. This policy controls
decimal pagination only. It does not change margins, the independent
third-page check, Arabic glyph handling or the general analysis endpoint.

Run `python -m pytest tests/pdf/test_formatting.py tests/pdf/test_pagination.py`
for generated fixtures.
The report retains a review status. It does not grant academic approval.

### Arabic logical page numbers in local PDF inspection

Run `python -m app.pdf.formatting --arabic input.pdf` in the same isolated
worker. To override the default, supply `--numbering-policy selected.json`
or pass a validated `ArabicNumberingPolicy` with `iug_ar_formatting=True`.
The caller selects one trusted policy per inspection. The English and
Arabic policies are deliberately distinct. The built-in IUG settings are

```json
{
  "organization": "IUG",
  "standard": "AR_THESIS",
  "version": "1",
  "front_letters": "أبتثجحخدذرزسشصضطظعغفقكلمنهوي",
  "start_after_letters": true,
  "first_number": 1,
  "count_dividers": true,
  "max_gap": 1
}
```

For an unprinted initial chapter, require the recognizable first chapter
divider, two unique adjacent letters from the configured sequence, and
the next two printed decimal numbers. Subsequent gaps use the same bounded
two-sided check as English. A footer that is absent stays absent in the
measurements. Separate the inferred logical number from any printed label.

The Arabic reader supports explicit horizontal text matrices with simple
WinAnsi digits or embedded TrueType Identity-H fonts with identity glyph
mapping. It reads the embedded Unicode cmap by glyph ID because PDF text
extraction can return incorrect digits. It requires ink in the center
footer band. Ambiguous glyphs, unsupported transforms and inconsistent
evidence cannot serve as anchors. The font cache is local to the file.
Only short structural labels and physical locations enter the report.

RTL index rows use the link rectangle's left edge. A wrapped fragment can
join an adjacent numbered fragment only at the same destination. Unlinked
text is outside this comparison. A discrepancy identifies the two numbers
and the destination. It cannot tell which field the author intended.

`numberingStatus` is independent of the overall format report.
`indexChecks` describe individual linked labels, `sequenceConflicts`
record printed departures from the configured run, and `unresolvedPages`
lists unconfirmed gaps after a recognized start. A correct link can coexist
with incorrect front-matter lettering or a later sequence conflict.
`unresolvedDividerPages` is the subset of those gaps with a recognized
short heading and an empty central footer band. A numbered page repeating
the heading stays in the run even when the policy excludes dividers.
The general indexes section is reported as `general_indexes`.
A decrease between printed decimal labels, including across unnumbered
dividers, raises `BODY_NUMBER_REGRESSION` and makes the numbering result
`MISMATCH`. An unreadable page interrupts this comparison. No inferred
value or index label is used as evidence of a decrease.

Use `max_gap: 0` for a direct-only control. Run
`python -m pytest tests/pdf/test_arabic_pagination.py tests/pdf/test_arabic_formatting.py`
with generated examples. Never commit private PDFs or extracted fonts.

### Selecting the IUG citation guide

Use the [graduate directory](https://research.iugaza.edu.ps/قوالب-وطرق-التوثيق-المعتمدة/)
as a separate input to calibration. The [directory snapshot](../../services/document-engine/app/docx/iug_citations.py)
covers the 39 rows checked on 2026-12-20. The first row groups four programs.
Supply the Arabic faculty and program labels and the thesis template language.
The optional faculty prefix `كلية` and repeated spaces are ignored. The printed
`القانون العالم` also accepts [القانون العام](https://newstdpost.iugaza.edu.ps/programe/برنامج-ماجستير-القانون-العام/).
Both spellings of `اللغة الإنجليزية` in the directory and program input work.

```sh
python -m app.docx.layout_preflight thesis.docx --iug-citation "كلية الآداب" "التاريخ" ar
python -m app.docx.layout_preflight thesis.docx --iug-citation "الهندسة" "هندسة الحاسوب" en
```

Read `citationProfile` separately from geometry. An unlisted faculty/program
pair or template language requires review. Never infer the program from
the text or fall back to a college-wide rule. For a bilingual program, use
the selected template while preserving the program's guide.

The local command now also emits a separate [citation review](../../services/document-engine/app/docx/iug_review.py).
It reads the same DOCX snapshot. The profile names the expected guide and
retains its source URL and SHA-256 where available. The review reports counts,
manual checks and up to 32 locations by one-based main-story paragraph ordinal.
It never returns prose, source keys, author names or note IDs. It never updates
a Word field, contacts a website or sets a grade. The ordinary preflight
without a program stays unchanged.

#### What the guide changes

- The directory links 26 programs to [admin-3](https://research.iugaza.edu.ps/wp-content/uploads/2021/12/admin-3.docx)
  and four Education programs to [edu-2](https://research.iugaza.edu.ps/wp-content/uploads/2021/12/edu-2.docx).
  Both use author and date. The review compares simple narrative and
  parenthetical forms to entries, including Arabic digits, undated works,
  year suffixes and multiple works. It distinguishes one candidate from
  several or none. A closing quotation mark followed by a citation with
  no recognized locator prompts review. Bracketed verse and hadith patterns
  indicate shape only. Verify the text, attribution and source manually.
- The [humanities, Sharia and Islamic studies guide](https://research.iugaza.edu.ps/wp-content/uploads/2022/01/طريقة-التوثيق-الجديد-للتخصصات-الانسانية-والشرعية-والإسلامية.docx)
  applies to nine programs. Check footnote targets, superscript runs,
  surrounding parentheses and page restart settings. A
  [section override](https://learn.microsoft.com/en-us/dotnet/api/documentformat.openxml.wordprocessing.footnoteproperties)
  takes precedence over a document setting. Missing settings stay unknown.
  Verify the printed sequence on each page. Repeated sources need the
  preceding citation and actual page boundary. Review title, author,
  volume and page in context. Scripture, hadith, manuscripts, interviews
  and other special types require their own source checks.
- Both local guide families place Arabic entries before foreign entries.
  Compare simple Arabic leading keys by author family for APA and title
  for humanities, ignoring initial ال, ابن and أبو. Review author ties,
  complex names and ambiguous alphabetization by hand. In humanities check
  numbered Arabic entries with an unnumbered Quran exception. For Latin
  entries inspect author order and explicit left alignment. The supplied
  templates show a hanging indent of 0.63 cm. A missing measurement stays
  unknown. For example, the Arabic template uses justified alignment on
  the foreign example, even though the written guide specifies left alignment.
- Mathematics specifies a LaTeX workflow with four front matter components.
  No bibliography style follows from that choice or a shared link. Unknown
  programs, unlisted template languages and Mathematics get a Word inventory
  without style-specific checks.

#### Ambiguities in the APA guides

Both linked Word guides list all three to five authors on first mention.
[APA 7](https://apastyle.apa.org/instructional-aids/test-apa-style-knowledge.pdf)
generally abbreviates from the first mention unless that creates ambiguity.
The local guides describe quotes shorter and longer than 40 words and show
quotation marks for the latter. [APA block quotations](https://apastyle.apa.org/style-grammar-guidelines/citations/quotations)
start at 40 words and omit the marks. Keep both differences visible for
review. Do not infer a violation from either convention.

#### Chicago comparison for the two programs

History and Regional and International Studies have separate directory links.
Neither establishes a verified system or edition here. Avoid following the
short links at runtime. The [Chicago manual](https://www.chicagomanualofstyle.org/tools_citationguide.html)
describes two systems. Use the [Scribbr examples](https://www.scribbr.com/chicago-style/citation-examples/)
as an 18th edition comparison, with the program edition left open.

```sh
python -m app.docx.layout_preflight thesis.docx --iug-citation "الآداب" "التاريخ" ar --chicago-system notes-bibliography
python -m app.docx.layout_preflight thesis.docx --iug-citation "الاقتصاد والعلوم الإدارية" "دراسات إقليمية ودولية" ar --chicago-system author-date
```

These commands demonstrate both options. Either program may use either
review focus. Omitting the option compares both without selecting one.
The notes review separates footnotes and endnotes, checks marker targets
and superscripts and counts possible full and shortened notes. The
author-date review compares names and years, including undated works,
and flags a possible extra comma before the year. Both patterns can occur
in the same document, including legitimate explanatory notes. Verify the
first use of each source, exceptions and source-specific punctuation
before deciding. The option is rejected outside a listed Chicago combination.

#### Reading the output

Read `citationReview.word.coverage` before using a count. Only native
fields and exact Word source links use the existing evidence producer.
A missing Word bibliography field can coexist with a typed bibliography.
A missing match in parsed text does not establish that a reference is absent.
The optional scan considers visible main-story text outside tables and
cached contents. It recognizes common list headings, Word bibliography
output and explicit Bibliography styles. It skips long paragraphs and
limits the candidate and reference scans to 5,000 items each. Check the
reported counters for skipped, unclassified or capped input. Lists in
tables, images, multi-paragraph entries and complex names need review.
No heuristic enters the fact set, calibration verdict or published standard.
`GUIDE_IDENTIFIED` is a lookup result. Compliance stays `NOT_EVALUATED`.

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

### Organization and standard font profiles

The document analysis is shared across standards. An operator can apply
a separate font profile for one exact organization and standard version in
the document engine. The profile has no defaults across tenants or versions.
It cannot rewrite a thesis, alter declared font facts or populate the shared
analysis cache. Neither the uploaded document nor a service request supplies
the registry, font paths or scope. Use the organization and version IDs from
the trusted check record. No policy is activated automatically.

Run the strict font trial first. Create a private JSON registry using the
reported pack digest and the site's approved mappings. These example IDs,
digest and families are placeholders.

```json
{
  "version": 1,
  "profiles": [
    {
      "organizationId": "org-example",
      "standardVersionId": "thesis-v3",
      "fontPackSha256": "0000000000000000000000000000000000000000000000000000000000000000",
      "rules": [
        {
          "family": "Original Serif",
          "weight": 400,
          "style": "normal",
          "mode": "SUBSTITUTE",
          "useFamily": "Approved Serif"
        },
        {
          "family": "Display Arabic",
          "weight": 400,
          "style": "italic",
          "mode": "SIMULATE_ITALIC"
        },
        {
          "family": "List Symbols",
          "weight": 700,
          "style": "normal",
          "mode": "SIMULATE_BOLD"
        }
      ]
    }
  ]
}
```

```sh
python -m app.docx.layout_preflight template.docx \
  --font-dir /private/approved-fonts --font-policies /private/profiles.json \
  --organization-id org-example --standard-version-id thesis-v3
```

The registry is limited to 256 KiB, 128 profiles and 64 rules per profile.
Duplicate keys, duplicate scopes, duplicate source faces, wildcards, missing
scope and mismatched digests fail closed. Exact matches take precedence.
Substitution takes one explicit step, preserving weight and style. A private
symbol cannot cross families. A symbol-only face needs the exact original
code in its Microsoft Symbol map. The worker never changes code points.
Simulation requires the same family's regular face. It applies a 12-degree
slant or a 0.025 em stroke to ink in memory, without modifying the font.
For synthetic ink, a control render with the same underlying faces must
agree on page count and all paragraph start and end page and vertical
coordinates. A difference blocks the candidate count.

The `fontPolicyTrial` report records the profile and pack digests and counts
the requested faces by resolution mode. Add `--font-names` only for local
diagnosis to see requested and physical faces. If a font is unavailable,
`sectionProbe` identifies blocked sections (one-based) and tests complete
sections separately. This probe never produces a whole-document count.

The independent comparison uses the installed exact profile by default.
For a different exact pack, add its digest as `referencePackSha256` on the
profile and pass `--reference-font-dir`. Both must be present together.
The reference is always rendered from the same source without mappings or
simulation. `referenceCheck` is `MATCH`, `DIFFERENT` or `INDETERMINATE`.
Only a match can populate `confirmedPages`. Equality of totals alone is
insufficient. A match applies only to this document and reference profile.
It cannot certify equivalence to Word or prove that all glyphs fit a box.
Neither `candidatePages` nor `confirmedPages` is published as a shared DOCX
fact or an approval. `docxEvidence` stays false on the local report.

## Optional line box calibration

Add `--calibrate` to the local scoped policy command to request
`calibrationTrial` alongside the unchanged strict and policy results.
The experiment uses the selected private pack, with no system fonts.
It never reads a PDF to place a paragraph. An independent PDF supplied
with `--preview` stays separate. Compare positions only after rendering.

Each position contains a structural node ID, a one-based section and the
top of the paragraph in points from the physical page edge. Complete trials
give one-based start and end pages. If any section is blocked, there is no
total. The remaining sections use `relativePage` and `relativeEndPage` from
the first measured paragraph of each section. Missing glyphs and simulation
drift withhold positions. The output contains no paragraph text. The trial
cannot confirm pages, populate the shared fact set or change a verdict.

The candidate uses physical horizontal-header ascent, descent and line gap
per em for text lines, distinguishes exact and minimum spacing, and applies
the complex-script font to punctuation in explicitly RTL runs containing
complex script. Manual line breaks can use distinct face heights. A tab
alone occupies a line. At the end of a section the multiple adds space
between lines without forcing extra trailing clearance. Contextual spacing
applies across adjacent matching styles. Paired automatic gaps collapse
between consecutive members of the same list at the same level.
Empty paragraphs with explicitly hidden marks keep their locators. A table
row may grow beyond its declared minimum. The current experimental estimates
use 14 pt for positive automatic body gaps, and 0.25 pt vertical table insets.

The second calibration profile resolves the character direction, size and
face of empty marks independently of paragraph direction. A regular face
in the same family may estimate blank mark metrics when a variant is absent.
For the second profile the worker estimated clearance below an inline object from the mark descent.
It preserves the first blank line at a leading manual break and checks
natural width before compressing justified text onto one line. A page break
immediately before an otherwise empty next-page section terminator shares
its boundary. Both locators survive. Explicit final cell gaps remain inside
cells. Tables with both horizontal edges explicitly set to `nil` on every
cell use zero vertical border allowance. These estimates require independent
comparison. Equal page counts cannot establish identical wraps or positions.

### Third calibration profile

`LINE_BOX_TRIAL_V3` and the conditional `TAB_MARKER_SPACE_V2` estimate
extra leading below a standalone inline drawing from the mark's natural
height times the excess over single spacing. The declared object height
already occupies the line. Exact and minimum spacing retain the previous
estimate. For single-spaced text with multiple font sizes, the trial
uses each run's vertical metrics on its own wrapped lines. The separate
section-end and manual-break handling remains in place.

A single outer horizontal table border with a supported width uses its
declared eighths of a point on the boundary row only. Direct table borders
take precedence over the named table style. A cell override on that edge
disables that estimate. Interior rows retain the previous allowance. In
this approximation an explicit outside rule sits outside the content
minimum. Complex border conflicts and style inheritance are not resolved.
Only calibration consumes these dimensions. The estimates do not alter
the shared evidence or determine whether a document passes.

For independent comparison, keep both the position of the first matching
text span and the highest matching span on that first baseline. A paragraph
can begin with a smaller font than the line's tallest run. These two
offsets answer different questions and must be reported separately.

### Fourth calibration profile

`LINE_BOX_TRIAL_V4` and `TAB_MARKER_SPACE_V3` start a tab-suffixed list
label at the paragraph's leading indent less its hanging amount. The label
and tab then advance to the text indent. The calculation uses the right
edge for RTL and the left for LTR. It only applies to start-aligned or
justified rows with text, no first-line override, no floating exclusions
or overlays, and a hanging amount within the indent.

For comparison with a reference that renders a bold request as regular
symbol ink, an operator can replace `SIMULATE_BOLD` in the list-symbol
example with `REGULAR_BULLET` in a separate pinned trial. The new rule
applies only during calibration to a top-level U+F0D8 bullet. It
requires the identical family and code point, a normal style, the 700
request and an available 400 face. An exact face still wins. If any
other span uses the requested face the exception is unavailable. No
stroke is added. This comparison cannot confirm pages or change ordinary
font requirements. Inspect ink and both coordinates independently because
matching vertical measurements can conceal a horizontal displacement.

### Approved phase 3 calibration

Use `--approved-calibration` for local reference comparisons. The broader
`--calibrate` experiments above remain diagnostic. Each approved registry
profile can include any subset of these rules and no others.

| Family            | Requested face    | Rule            | Physical face                        |
| ----------------- | ----------------- | --------------- | ------------------------------------ |
| Times             | 400 or 700 normal | SUBSTITUTE      | Times New Roman with the same weight |
| Simplified Arabic | 400 italic        | SIMULATE_ITALIC | Same family, 400 normal              |
| Wingdings         | 700 normal        | REGULAR_BULLET  | Same family, 400 normal, only U+F0D8 |

Exact matches win. The approved mode rejects reserved marker space.
Keep the original DOCX font requirements and ordinary page evidence
independent. Repeat the comparison for every change of engine revision,
institution, standard version, profile, font pack or document pair.

Run the command first without `--review` to collect digests and node IDs.
Supply a local review JSON file for the second step. The operator must
confirm that the reference was exported in Word from the same saved DOCX.
A matching page count alone cannot establish that relationship.

```sh
python -m app.docx.layout_preflight thesis.docx --preview thesis.pdf \
  --font-dir /private/fonts --font-policies /private/profiles.json \
  --organization-id ORG --standard-version-id VERSION \
  --approved-calibration --review /private/observations.json
```

The [review model](../../services/document-engine/app/docx/calibration_review.py)
defines the input. A [synthetic example](../../services/document-engine/tests/docx/test_calibration_review.py)
exercises the inclusive limits. Keep inputs and outputs local. Record the
two file digests, profile and pack digests, and check the following per pair.

- Record each point once by node ID and one-based physical reference page.
  Include chapter, abstract and index starts. Include at least one checkpoint
  on every page. Omit the height on page-only landmarks.
- Use 50 or more independent text measurements spanning the beginning,
  middle and end. Use the highest matched span on the first baseline.
  The nearest-rank 95th percentile of absolute differences must stay within
  one point and the maximum within two points.
- Key markers by paragraph ID. Include every regular bullet listed by the
  trial. Each axis must be within half a point and the absolute ink area
  change within five percent. Reject overlap.
- Key boxes by the reported table and image IDs. Supply all four measured
  edge differences in points. Each absolute difference must be at most one.
- Confirm all critical starts, objects and content visually. Leave the
  corresponding flag false when uncertain, when text is clipped, or when
  anything is missing or overlaps. These flags are operator observations.
  The command does not derive them from a PDF page count.

The command runs the preflight twice, verifies source integrity and compares
both outputs. Incomplete or conflicting observations require review. Invalid
inputs stop the command. Neither status certifies a thesis or changes the
result of a production check. Keep the four development examples separate
from the eight independent validation examples across Arabic and English
master's and doctoral work.

### Mode 14 table margins in approved calibration

`LINE_BOX_TRIAL_V5` covers supported adjustments to ruled tables.
`LINE_BOX_TRIAL_V6` also covers unruled tables. `adjustedTables` identifies those tables. The ordinary
profile and unapproved geometry trials keep their previous behavior.

For an explicit compatibility mode of 14, check the named or default table
style for one symmetric pair of horizontal cell margins (60–360 twips).
For ruled tables, skip ambiguous styles, direct overrides, cell spacing, nonzero indents,
unsupported alignments, missing top or bottom rules and uncertain mappings.
The calculation is limited to top-level tables and must fit the sheet.
Preserve the width of a start-aligned fixed or automatic table and move its
leading rule out by the margin. A full-width percentage grid must corroborate
the body width plus both margins and keep each column at least as wide as
the original estimate. Account for the fixed renderer padding exactly once.

An unruled grid must use the default table style without inheritance or
conditional formatting. Require a fixed width matching the column sum,
left-to-right column order and no visible or ambiguous cell borders.
Preserve the centre of a centred grid and the paragraph offset of a
start-aligned grid. Remove synthetic horizontal rules only after fit checks.
Compare the centres of centred text or leading edges of left-aligned text
against the reference on the same page. The `borderlessTables` list triggers
`BORDERLESS_TABLE_REVIEW` because text alone cannot verify invisible edges.

The approved trial also reports `pictureProjections` for supported embedded
pictures with no wrapping, in single-page main-body paragraphs on single-column
sheets. Project column and paragraph offsets independently for each drawing,
including repeated references to the same media. Bounds are in points from
the top left of the physical sheet. An `INSIDE` projection still needs PDF
evidence. Both `PARTIAL` and `OFF_PAGE` trigger `PICTURE_PLACEMENT` even
when the supplied edge differences are zero. Source anchors remain intact.

Use independent edge checks. Compare visible outer rules separately from
cell content and paragraph locations. A grid without visible rules needs a
different reference measurement. A drawing with an off-sheet anchor cannot
be counted as a successful image comparison without a matching reference.

### Conditional flow around missing list markers

Use `--calibrate --probe-marker-space` only with an operator-selected, pinned
policy. This separate local sensitivity test asks how the document would
flow **if** every unresolved marker fitted its hanging indent and the adjacent
text line. It requires a single private-use bullet, a tab suffix and a
positive hanging indent within the specified leading margin. Only top-level
body list items qualify. Missing body, cell or overlay fonts block the probe.

The engine keeps the label in memory, reserves the tab width without drawing
a glyph, and checks the remaining fonts and text as usual. It neither extracts
fonts from a PDF nor converts a private character. Compare the reserved space
with an independent reference after rendering. Confirming that space alone
cannot validate the font, bullet shape or simulated weight.

`markerSpaceProbe` has a distinct profile. Successful probes return
`conditionalPages`, paragraph positions and reserved widths. The probe always
keeps `candidatePages` null, `glyphsVerified` false and `docxEvidence` false.
A missing unrelated glyph or a simulation mismatch withholds both positions
and totals. The normal calibration and policy reports remain separate. No
conditional result can be published as DOCX evidence.

## Regression evidence

The synthetic fixtures in
[the analyzer tests](../../services/document-engine/tests/docx/test_thesis_layout.py)
[template tests](../../services/document-engine/tests/docx/test_template_layout.py)
[complex layout tests](../../services/document-engine/tests/docx/test_complex_layout.py) and
[font profile tests](../../services/document-engine/tests/docx/test_font_policy.py)
cover both language orders, a 200-word abstract fitting one page and spanning
two, natural wrapping, explicit breaks, stale page hints, missing fonts and
glyphs, index switches, linked results, captions, table positions, reference
styles, concurrent analysis and source integrity. Run the document engine
tests and the contracts and web suites before proposing a release. No private
templates are committed.

### Visual review of covers, bidi text and cached contents

Compare physical pages, including unnumbered covers and scanned sheets.
In the local line-box trial, positioned text uses its own paragraph spacing
and font metrics, independent of the paragraph holding the drawing. For
approved mode 14 documents only, the trial mirrors explicit left and right
alignment on plain RTL body rows. It leaves centered, logical, table, TOC,
wrapped and positioned text alone. The optional `visualCalibration` counts
describe the scope of the trial, not the number of verified matches.

Approved calibration checks internal TOC hyperlinks whose local anchor
starts with `_Toc` and matches their PAGEREF instruction, including instructions
split across runs. If no bookmark with that name exists in the main part,
`unresolvedTocLinks` gives the affected paragraph count and at most 32 node
IDs. `TOC_LINK_REVIEW` prevents a clean review even when every position
matches. The check does not resolve external links, validate cached page
numbers, update fields or write to the source. Check the visible entries,
printed labels and target headings separately against the Word export.

Review actual image content, table rules, shading, equations and footers
in the independent export. A reserved rectangle in a measurement trial
cannot establish that an object was painted correctly. Keep content and
object review open when those comparisons are incomplete.


### Exact line spacing and isolated acceptance

DOCX analyzer 9 applies the declared exact line height to every non-empty text
line in supported paragraphs. Previously only the leading between wrapped
lines reflected that setting. Separate single-line paragraphs could pack
too tightly. The standard profile now divides the specified height into
top and bottom edges. The scoped calibration pass still calculates the
baseline from its own font metrics. The API selects version 9 for new
checks. Existing evidence stays immutable.

The [local test instructions](../phase3-local-stage.md) include the
eight-document synthetic comparison. A matching page count in that probe
does not establish Word fidelity or replace the independent validation set.
