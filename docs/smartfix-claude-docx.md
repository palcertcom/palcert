# Optional full Word correction

This opt-in SmartFix path is disabled by default. Existing measurement consent never authorizes a file transfer. The client uses a separate authenticated endpoint and requires a new confirmation for the displayed quote. The owner must have permission to share all embedded data, including metadata. Check the institution's data processing agreement before enabling this feature.

## Staging configuration

Use a separate Anthropic workspace and synthetic documents during acceptance testing. Keep the API key on the server. The API requires its existing AI configuration, the direct Anthropic provider, standard provider retention, no custom base URL, and SMARTFIX_CLAUDE_DOCX_ENABLED=true. The web build separately requires NEXT_PUBLIC_SMARTFIX_CLAUDE_DOCX_ENABLED=true. Deploy the compatible engine first. Never enable the file option for a zero-retention workspace.

An optional SMARTFIX_CLAUDE_TEMPLATE entry has the form versionUUID:standardContentHash:templateSHA256. Mount only an explicitly authorized, sanitized public DOCX under /run/palcert/templates/ named by its lowercase SHA256 plus .docx. A different standard never receives this file. A matching binding with a missing or corrupt file fails closed. Do not commit templates, personal files or credentials.

## Processing and verification

1. POST /smartfix/checks/{checkId}/full-document-plan accepts priceQuoteId and fullDocumentConsentVersion equal to claude-full-docx-v1. The API checks ownership, input integrity, the published rule snapshot and the existing SmartFix reservation. Refused documents and checks without editable failures do not require an upload.
2. Up to three calls use the complete Word file, the engine's rule outcomes, applicable formatting constraints, and the last verified copy on subsequent rounds. The existing pricing model reserves one correction. Operator costs for server-side execution and model input can exceed the text-only token estimate.
3. The planner accepts a single DOCX plus structured formatting targets. The engine replays only permitted actions on the original and checks the returned package against the replay before reevaluating the candidate. Differences such as metadata rewrites or reordered Word nodes can cause a conservative rejection. Only a locally rebuilt, user-approved copy passes through the ordinary quarantine, content proofs and final independent check. A passing result is technical evidence only.
4. Inputs request one-hour expiry. The adapter deletes known inputs and generated files in cleanup and retries once. Alert on FILE_CLEANUP_FAILED and reconcile unconfirmed deletions and unreported generated files in the dedicated workspace. A lost response may leave unknown outputs. Container data may persist for up to 30 days even after Files API deletion. Limit the HTTP request to five minutes plus cleanup and configure staging timeouts accordingly.
5. Compare the original and recheck counts, inspect the change manifest, download the delivered Word version through the authenticated document service and use browser print for a PDF of the report. PDF input and conversion of the corrected thesis to PDF are outside this workflow.

## Acceptance before activation

Verify actual upload, the supported model and docx skill, expiry, download, cleanup and charge reconciliation using an authorized synthetic Arabic document. Test rejection of edited text, added parts, unsupported formatting, a non-empty third page under the relevant standard, and interrupted requests. Confirm a second attempt never uses a rejected candidate. Disable both switches to stop new transfers. No schema change is needed.

[Anthropic Files API](https://platform.claude.com/docs/en/build-with-claude/files) · [Skills](https://platform.claude.com/docs/en/build-with-claude/skills-guide) · [Code execution](https://platform.claude.com/docs/en/agents-and-tools/tool-use/code-execution-tool)
