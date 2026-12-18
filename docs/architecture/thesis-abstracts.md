# Bilingual thesis abstracts (DOCX analyzer 7)

## Setting up a draft standard

Choose the standard for the submitted thesis language. Under Section, select a
bilingual abstract preset. Create one direct presence rule for each language
and add a word limit only when the standard requires it. A preset clears the
previous limit. The author sets the threshold and whether the rule blocks
certification. Existing published versions and manual rules are unchanged.

| Thesis  | First abstract          | Second abstract         |
| ------- | ----------------------- | ----------------------- |
| English | `THESIS_EN_ABSTRACT_EN` | `THESIS_EN_ABSTRACT_AR` |
| Arabic  | `THESIS_AR_ABSTRACT_AR` | `THESIS_AR_ABSTRACT_EN` |

Use `SECTION` with the key above. `abstractPresent` uses `EQUALS` with a BOOLEAN
true. A known empty abstract supplies false, so EXISTS would be wrong.
`abstractWordCount` uses an integer and WORDS. Set `DETERMINISTIC` and autofix
`NONE`. A sample condition for the Arabic abstract of an English thesis is
given below. It is a rule fragment, not a portable standard.

```json
{
  "scope": {
    "kind": "SECTION",
    "sectionKey": "THESIS_EN_ABSTRACT_AR",
    "property": "abstractWordCount"
  },
  "operator": "GREATER_THAN_OR_EQUAL",
  "expected": { "type": "NUMBER", "number": 200 },
  "unit": "WORDS"
}
```

The corresponding Arabic thesis requires both abstracts in reverse order.
Do not copy that minimum across language profiles. The threshold lives in
the standard. There is no institution-specific threshold in the analyzer.

## Evidence and limits

The first profile expects standalone English then Arabic titles. The second
expects Arabic then English. The exact vocabulary in `app/docx/abstracts.py`
includes Abstract, ملخص الرسالة and ملخص الدراسة. The other title bounds the
first section. A known following section such as Dedication or Epigraph Page
bounds the second. Label normalization never changes the source or counted
text. The existing word tokenizer receives each visible final-view paragraph
with adjacent formatting runs joined. Titles, cached contents, headers,
footers, notes, text boxes and subsequent sections cannot contribute words.

Coverage records structural title and exclusive end coordinates when measured.
A known empty section fails presence and supplies no count. Only a closed
declaration-to-following-section interval can establish a missing title.
Duplicate titles, incomplete pairs, unsupported structures, recognized template
prompts, a conflicting order or an unbounded end can leave a measure unavailable.
The strict checks do not infer translation quality or authenticate authorship.
A script sanity check is not language detection. Unrecognized free-form labels,
unmarked boundaries and custom templates require separate acceptance testing.

An unavailable measurement yields INDETERMINATE without requesting a human.
No new facts contain manuscript excerpts. No edits, original file uploads,
rendered page checks, PDF support or publication of standards are involved.
Deploy the API cache identity and document analyzer together. Analyses from
version 6 must be recomputed for these scopes.

## Verification

Run from the repository root with the project's dependencies installed.

```sh
(cd services/document-engine && python -m pytest tests/docx tests/engine tests/contracts/test_analyzer_envelope_versions.py)
pnpm --filter @palcert/contracts exec vitest run src/standards/rule-validation.spec.ts
(cd apps/web && pnpm exec vitest run src/components/__tests__/rule-builder.spec.tsx)
node packages/contracts/scripts/generate-evaluation-types.mjs --check
```

The DOCX tests exercise both HTTP routes and verify 199, 200 and 201 words,
hidden text, edits, split runs, TOC fields, ambiguous boundaries and isolation
of rule thresholds. All fixtures are synthetic.
