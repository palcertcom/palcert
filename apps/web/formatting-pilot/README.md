# Private thesis formatting pilot

This Arabic UI checks Arabic and English PDF layout locally. It never submits a thesis to the API, creates a check record, charges a user, or issues a certificate. The browser analyzer uses PDF.js and its own measurement code. It is separate from the isolated Python profiles in services/document-engine. No server-side report integration or migration is enabled.

## Build for a restricted staging origin

From this directory with Node 22.13+ and npm, install the renderer outside the monorepo and point the build to it.

```sh
deps="$(mktemp -d)"
npm install --prefix "$deps" --ignore-scripts --omit=optional --no-save pdfjs-dist@5.6.205
node --test pilot.check.mjs
NODE_PATH="$deps/node_modules" node build.mjs
```

The build writes an allowlist to apps/web/public/formatting-pilot. Supply an absolute output directory to build.mjs for standalone static hosting. Serve .mjs as JavaScript over HTTPS with authentication at the hosting boundary. For Next standalone, include the generated folder in the staging public assets and set NEXT_PUBLIC_FORMATTING_PILOT=true at build time to show the link under My checks. The flag controls navigation only. Do not include the directory on public builds. No dependency downloads are needed at runtime.

## Verification

Try the synthetic sample. It contains four A4 pages, two matching links, a right margin violation on PDF page 4 and no verified Arabic abstract. Check the PDF download, reset and repeat. A non-PDF, an encrypted file or an unsupported geometry must never produce a passing report. No real files, private fonts or reports belong in source control.

## Limits

- Only PDF with readable text and standard page geometry, up to 50 MiB and 400 pages. Scans, mixed numbering, missing index evidence and ambiguous digit maps require visual review. There is no OCR.
- The profile checks visible ink, selected typography, preliminary layout and internal destinations. It does not assess arguments, references for accuracy, language quality, plagiarism or native Word settings. Detecting a structural heading is only a layout aid.
- Scope of the three verdicts is the checks performed. Confirmed errors take precedence over review items. Margin totals count each affected main/reference page once, excluding separate preliminary and appendix items. Index totals cover recognized printed rows. Individual checks can still need review.
- The Arabic A4 download combines margin sides, preserves the affected page list, and paginates as needed. It uses raster pages for portable Arabic rendering. Use the on-screen table for selectable text and side-specific detail.
- Compare with the [university templates](https://research.iugaza.edu.ps/قوالب-وطرق-التوثيق-المعتمدة/) and visually review borderline measurements before acting. A technical pass is never final institutional approval.
