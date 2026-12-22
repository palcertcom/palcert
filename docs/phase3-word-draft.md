# Word analyzer 10 and English PhD 1.6

Local draft for review. No migration, publication, payment or provider access is needed.
Apply to a disposable checkout of commit `0c1c0172267742a578f1c4738e3939a4ba592e6b`.
The 25 modified base blobs were individually checked against that release.
The old analyzer identity and historical reports remain distinct.

## Independent Word standard and new standards

Use the privately supplied template `IUG.PHD.EN.WORD.CE-1.6.palcert.json`
for the English PhD Computer Engineering workflow. Its code is
`IUG.PHD.EN.WORD.CE`. The earlier draft under `IUG.PHD.THESIS.EN.FORMAT`
is an intermediate build input only. Never choose it when creating the
independent standard. Existing 1.5 checks and versions keep their identity.

In an isolated organization with an active thesis document type, open
Standards and select the JSON package in the Word 1.6 card. The server
validates the file and the card checks the reviewed hash before showing
the 45 rules. Select the doctoral type, review the names, code and version,
and confirm Create independent draft. This flow only creates a new
definition. Saved drafts are editable. Publication and inclusion in the
check catalogue remain separate operations. No rule file is served as a
public browser asset.

For a blank definition use New standard, then follow the link to add the
first version and rules. Alternatively open a saved version with rules and
choose Create a standard from this version. This copies the saved rules via
the tenant-scoped export, preview and import endpoints. Unsaved changes and
publication status are excluded. Supply a fresh code and review the names,
version label, document type, references and programme-specific rules.
The clone carries the source package provenance. The template paths require
read, create definition, create version and write rules permissions.

## Reproduction

Use the pinned workspace dependencies and the local Python environment in
[the Phase 3 procedure](phase3-local-stage.md). Provide the original portable
package to the first command as a file. The tool verifies its canonical hash
and refuses a pre-existing destination. The generated file is a DRAFT.
No seed, import or database command is part of this procedure.

```bash
pnpm --dir packages/contracts build
node scripts/local/word-standard-16.mjs "$source15" "$draft16" "الهندسة" "هندسة الحاسوب"
node scripts/local/word-standalone.mjs "$draft16" "$independent16"
export PALCERT_TEST_WORD_PACKAGE="$independent16"
(
  cd services/document-engine
  python -m pytest tests/docx/test_word_checks.py
  PYTHONPATH=. python ../../qa/word-standard-16.py "$independent16"
  PYTHONPATH=. python ../../qa/phase3_word.py
  PYTHONPATH=. python ../../qa/phase3_smartfix.py
)
```

Use absolute paths outside the repository. The standards transfer test uses a synthetic package unless PALCERT_TEST_WORD_PACKAGE points to a private local file. The builder uses the English programme directory, refuses
unknown or incompatible profiles and checks all rule definitions with the
portable reader. This is an institution-specific draft. The engine itself
has no institution-dependent mutation policy. The standard checks Word's
declared bibliography style and native citation links. A matching declaration
does not validate rendered APA syntax. Never update a source entry for a
formatting correction.

## Scope and evidence

* 20 rule codes retained from 128, 25 new, 108 held outside the working draft.
  Template-specific header presence, indents, style identifiers, object layout,
  file hygiene and list resets need explicit decisions before readoption.
  The old package remains unchanged. Guide reference
  [IUG graduate studies](https://research.iugaza.edu.ps/قوالب-وطرق-التوثيق-المعتمدة/).
* The 42 blocking rules and the 0.1 mm size tolerance are draft decisions.
  The pre-defence third page is a project requirement. The equation range is
  nonblocking because only some long equations may use smaller text. The two
  citation diagnostics are also nonblocking. SmartFix delivery still requires
  complete rechecking across the whole standard.
* English body properties use explicit body styles or plain paragraphs below
  recognized chapter starts. A paragraph with an Arabic segment, a recognized
  equation, a protected font, a field, a list or an illustration is excluded
  as a whole. This trades coverage for fewer unsafe changes. Tables and
  native math have independent size measurements. Inherited math sizes and
  OLE previews are unavailable. Existing generic paragraph properties remain.
* Pages are PalCert REFERENCE_V1. Only supported section geometry, known fonts,
  simple PAGE footers, direct internal bookmark links and unambiguous PAGEREF
  rows can establish a match. A stored page count cannot establish a result.
  Indirect field switches, complex floating shapes and missing fonts can
  withhold evidence. Missing or ambiguous evidence should be inspected as
  such. This does not certify Microsoft Word pagination. A PDF export is
  independently checked by the [local PDF procedure](phase3-local-stage.md).
* SmartFix uses the same measurements during planning and rechecking.
  17 rules permit attempts at registered formatting edits. A positive four-rule
  fixture validates a bounded correction and a full 45-rule rescan. The
  incomplete synthetic thesis must remain ineligible for full delivery.
  The UI provides the two existing check reports alongside the copy and print
  controls. Do not treat the four-rule control as full release acceptance.

## Before any promotion

Review the held rules and blocking policy. Exercise a passing 45-rule thesis
and a fully corrected deliverable using licensed fonts and paired Word exports.
Run authenticated browser, storage, provider and billing integration in a
separate test tenant. No currently published standard is modified here.
