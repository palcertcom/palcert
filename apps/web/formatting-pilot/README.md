# Private thesis formatting pilot

This page describes the standalone build. For the panel in New check and the unified PDF reports, see [integrated reports](../../../docs/phase3-integrated-reports.md).

The static build checks Arabic and English PDF layout locally. It never submits a thesis to the API, creates a check record, charges a user, or issues a certificate. The browser analyzer uses PDF.js and its own measurement code. It is separate from the isolated Python profiles in services/document-engine. The [loopback acceptance server](../../../docs/phase3-local-stage.md) separately adds an opt-in engine comparison to the screen and downloaded reports. Its checkbox and same-origin permission are absent from the static build. Neither path writes to the platform database.

## Build for a restricted staging origin

From this directory with Node 22.13+ and npm, install the renderer outside the monorepo and point the build to it.

```sh
deps="$(mktemp -d)"
npm install --prefix "$deps" --ignore-scripts --omit=optional --no-save pdfjs-dist@6.2.108 pdf-lib@1.17.1
node --test pilot.check.mjs
NODE_PATH="$deps/node_modules" node build.mjs
```

The build writes an allowlist to apps/web/public/formatting-pilot. Supply an absolute output directory to build.mjs for standalone static hosting. Serve .mjs as JavaScript over HTTPS with authentication at the hosting boundary. For Next standalone, include the generated folder in the staging public assets and set NEXT_PUBLIC_FORMATTING_PILOT=true at build time to show the link under My checks. The flag controls navigation only. Do not include the directory on public builds. No dependency downloads are needed at runtime.

## Verification

Try the synthetic sample. It contains five A4 pages with a blank third sheet, two matching links, a right margin and footer violation on PDF page 5 and no verified Arabic abstract. Preview the page shift, apply it, and check that both confirmed issues disappear while the overall status still requires review. Download the corrected document, reset and independently scan it again. A non-PDF, an encrypted file or an unsupported geometry must never produce a passing report. No real files, private fonts or reports belong in source control.

## Mandatory third sheet

Physical page 3 (cover counted as page 1) must exist and render white across its full area, including headers, page numbers, graphics and visible annotations. Check this before the language and text gates. A blank third sheet is expected and exempt from the generic scan warning. The correction worker never moves or clears that page. Move any material in the editable source instead. This is a PalCert project requirement for both language profiles.

## Limits

- Only PDF with readable text and standard page geometry, up to 50 MiB and 400 pages. Scans, mixed numbering, missing index evidence and ambiguous digit maps require visual review. There is no OCR.
- The profile checks visible ink, selected typography, preliminary layout and internal destinations. It does not assess arguments, references for accuracy, language quality, plagiarism or native Word settings. Detecting a structural heading is only a layout aid.
- Scope of the three verdicts is the checks performed. Confirmed errors take precedence over review items. Margin totals count each affected main/reference page once, excluding separate preliminary and appendix items. Index totals cover recognized printed rows. Individual checks can still need review.
- The Arabic A4 download combines margin sides, preserves the affected page list, and paginates as needed. It uses raster pages for portable Arabic rendering. Use the on-screen table for selectable text and side-specific detail.
- Compare with the [university templates](https://research.iugaza.edu.ps/قوالب-وطرق-التوثيق-المعتمدة/) and visually review borderline measurements before acting. A technical pass is never final institutional approval.

## AI-assisted correction in the browser

The local k-nearest-neighbour regressor in src/placement.mjs uses 4,100 labelled synthetic displacements per axis. It estimates the inverse shift from the measured edge surplus and optional footer offset. No language model, remote inference, document training or customer telemetry is used. Only numeric layout features enter the regressor.

- A deterministic constraint check restricts the estimate to a whole-pixel displacement with enough room on the opposite side and a safe position for the footer. Translations are limited to 10 mm horizontally and 7 mm vertically. The user can preview page numbers and offsets before applying.
- A separate worker wraps existing PDF page content in translation operators. It cannot reflow paragraphs, resize tables or fonts, rewrite labels, change page counts or move the footer separately. Pages containing annotations are excluded. Signed documents, forms and unsupported interactive PDFs are refused. Check destinations visually if a bookmark points to a precise coordinate.
- The browser verifies the input digest, loads the new bytes independently with the same language and scanner, and runs the same decision function on the actual output. An additional inverse render is solely for image equality checks. The program checks per-page text, links, rendered pixel digests, positions, remaining issues and evidence coverage. A changed or inconclusive result prevents release. Partial improvement can still be a failed report. Approval is never inferred from correction.
- This private PDF feature is independent of the server-side DOCX SmartFix service. Use an editable source when correction would require changes within a page.

## Checking index coverage

Unresolved entries and conflicts show the link position, the printed label and
the physical PDF destination where available. On request the browser renders
a highlighted source strip and the destination locally. These images are
excluded from downloads. The PDF report includes up to 40 structural details.
The English pilot also checks whether a detected preliminary Declaration
heading before the first index has a readable incoming index entry. If this
cannot be confirmed, the result requires review even with a perfect match
ratio. This does not infer the missing number or certify all required headings.
