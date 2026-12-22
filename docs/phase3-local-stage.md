# Phase 3 local acceptance

This procedure runs on a disposable Linux workstation or VM. It binds only
127.0.0.1. Use generated documents. Keep production credentials, databases,
real payments, customer files and production storage outside the environment.
It does not invoke GitHub Actions, deployment scripts or database migrations.

## Start a session

Use Node 22.13+ and Python 3.11 or 3.12. From the repository root, install the
pinned workspace packages and a separate pilot renderer. Use a fresh directory
outside the checkout for the virtual environment and renderer.

```bash
set -eu
work=$(mktemp -d)
python3 -m venv "$work/python"
source "$work/python/bin/activate"
python -m pip install -e './services/document-engine[dev]'
npm install --prefix "$work/pdf" --no-save --ignore-scripts --omit=optional pdfjs-dist@6.2.108 pdf-lib@1.17.1
export PHASE3_MODULES="$work/pdf/node_modules"
bash scripts/local/phase3-stage.sh serve
```

Use the printed loopback URL with user `stage` and the ephemeral password in
that terminal. Do not share it or redirect the server console to a public log.
Stop with Ctrl+C. The launcher removes the temporary static build. Closing the
browser clears the temporary UI state. Keep the dependencies only for reruns.

The default is in-browser inspection. Select the checkbox after choosing a
file to run the same-origin engine comparison on the original and any corrected
copy. Only the PDF and its digest travel to the local server. The optional
researcher label stays in the browser. The server uses the real isolated PDF
worker with a 50 MiB, 400-page and 120-second limit. It returns aggregate
evidence and issue locations. Findings from the browser and engine appear
separately in the downloaded report. Do not add overlapping counts. The stage
cannot grant institutional approval, bill, store an official report or issue
a certificate. Missing or incompatible engine results stop the requested check.

## Divider policy

For this trial keep the scoped IUG Arabic profile's existing
`count_dividers=true`. A recognized divider can occupy a place in the count
without a printed footer. The first printed 1 stays authoritative. Conflicting
numbers remain unresolved. A printed decrease is reported under either policy.
For a separate comparison launch with `serve --exclude-arabic-dividers`.
The setting is selected at launch, never from uploaded data. It has no effect
on the English profile or any production standard. Confirm the institution's
choice before turning inferred values into binding results.

## Reproduce offline acceptance

After preparing dependencies, the following checks require no third-party
account. Use pnpm 10.34.10 and the matching Playwright Chromium installation.
The Word matrix additionally needs LibreOffice with DejaVu Sans Mono.
The browser test starts its own disposable server on 127.0.0.1 port 18787.

```bash
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
node --test apps/web/formatting-pilot/pilot.check.mjs
bash scripts/local/phase3-stage.sh test
(
  cd services/document-engine
  python -m pytest tests/pdf/test_stage.py tests/pdf/test_arabic_pagination.py tests/docx/test_thesis_layout.py tests/smartfix/test_ai_formatting.py
  PYTHONPATH=. python ../../qa/phase3_word.py
  PYTHONPATH=. python ../../qa/phase3_smartfix.py
)
```

The synthetic DOCX transfer goes through the TypeScript adapter with an
in-memory provider double and the Python engine's real planning, candidate
verification, apply and recheck endpoints. It has no live switch. The Word
matrix compares page counts with an independent LibreOffice export, checks
the physical third page, verifies the source digest and repeats measurements.
It also verifies refusal of a blank paragraph without measurable mark height.
No independent student document or Word-produced reference is included.

## Separate checks before rollout

- Validate eight independently sourced DOCX files and their Word PDF exports
  under the approved font profile, including line offsets, page assignments,
  objects and links. Generated examples do not meet this requirement.
- Keep both full-DOCX feature switches off. Follow the separate
  [provider acceptance procedure](smartfix-claude-docx.md) only with authorized
  test accounts. Live Anthropic, extraction and Stripe tests stay disabled.
- The isolated API suites use test doubles, PostgreSQL, Redis and an emulated
  S3 store. Browser tests exercise the standalone stage, not the entire
  authenticated or paid production workflow.
- Repeat CI and release-image checks on the eventual approved branch.
  This local procedure does not authorize a merge, promotion or cutover.

## Temporary Pillow restriction

The engine uses pikepdf, which requires Pillow. For [CVE-2026-137940](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9)
the container build and disposable CI installs remove both ImageMath and its
native extension from Pillow 13.0.0. The installed distribution metadata and
the unfiltered pip-audit result remain intact. The final image must verify the
modules are absent and that Pillow core and pikepdf can still run. Normal
workstation installs do not remove these modules. In a **fresh, disposable**
virtual environment, run the following from the checkout before local testing.

```bash
python scripts/ci/pillow_guard.py prune
python scripts/ci/pillow_guard.py verify
```

The audit rejects other findings, skipped packages, a reported fix or this
exception on or after 2027-01-15 UTC. Replace the pin with a fixed upstream
release, remove the exception and rerun both the audit and the image tests
before that date. Do not carry the exception to a different version.
