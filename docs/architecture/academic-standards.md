# Academic standards for institutions, faculties and programs

## Set up a standard

In the organization's Standards page, open the academic panel. Select an active document type, a language and local family and degree codes. Leave faculty and program empty. Preview the effective standard. If none exists, create the institutional standard, open it, add a version and its rules, validate and publish it with the existing editor.

The standard code carries the academic scope in the existing portable format. This is opt-in. No database migration or change to unprefixed standards is required.

| Example code                     | Scope for the selected document type |
| -------------------------------- | ------------------------------------ |
| `ACAD1.FORMAT.EN.MASTER`         | Institution, English master's degree |
| `ACAD1.FORMAT.EN.MASTER.ENG`     | Engineering faculty                  |
| `ACAD1.FORMAT.EN.MASTER.ENG.CSE` | CSE program                          |

The language segment is AR or EN. Other segments use ASCII uppercase letters and digits, with a 64-character limit for the entire code. Programs require a faculty. Codes are unique within the organization. Use distinct family codes for different document types sharing the same scope. The document type of an academic standard is fixed.

## Preview and specialize

`POST organizations/:organizationId/standards/academic/resolve` takes `code` and `documentTypeId` and requires standard read permission. The server uses its clock and the authenticated organization. Only active standards of that active document type with a published version are eligible. The start date is inclusive, the end date exclusive and omitted boundaries are open. A program takes precedence over its faculty, then the institution. A tie at the selected level is an error. No eligible version gives a null match.

Preview a narrower scope. Choose a numeric rule by its stable code, supply a new value and record the policy reference. Provide both standard names and a version label. The derive action requires read, standard creation, version creation and rule writing permissions.

`POST organizations/:organizationId/standards/academic/derive` accepts the same scope plus `sourceVersionId`, `ruleCode`, `value`, `reference`, `nameEn`, `nameAr` and `versionLabel`. The server locks the source and resolves the scope again. A stale or unrelated preview cannot be used. The operation creates a separate standard and a **draft** containing a copy of all parent rules and validity dates, overriding one numeric value and its policy attribution. The audit records the source version, hash and change. Later parent publications do not rewrite the copy.

Use the draft editor for further edits, including any labels that mention a changed threshold. A draft never overrides a published standard. Use the existing standard's version editor if the target code already exists.

## Publication and transfer

Validation and publication both check direct DOCX measurement support, type, unit, abstract language and the absence of automatic edits. Repeated measurements on the same serialized scope are blocked except for one compatible numeric lower and upper limit in the same unit. The interval must contain an integer for counts. Distinct scopes are evaluated independently.

Export the version using the standard JSON export. In the target organization preview the package, choose a compatible local document type and import as a new standard with the original code to preserve scope. The result is a local draft. Selecting a different destination code deliberately changes the scope. The package carries the rules and policy references. It does not transfer tenant identifiers or publication authority.

These operations manage standards only. They do not route live submissions, read thesis files, change document text or initiate any AI or manual evaluation.
