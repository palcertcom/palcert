import assert from 'node:assert/strict';
import { test } from 'vitest';
import { auditReferences } from '../../../formatting-pilot/src/reference-audit.mjs';

const ref = 'Ramos, J. (2022). A synthetic example. Sample Press.';
const other = 'Lee, T. (2021). A second example. Sample Press.';
const line = (text: string, i: number) => ({ text, where: 'فقرة ' + (i + 1) });
const run = (style: string, text: string, refs: string[], options = {}) =>
  auditReferences(
    { lines: [text, 'References', ...refs].map(line), format: 'DOCX', ...options },
    style,
  );
const codes = (r: ReturnType<typeof auditReferences>) =>
  [...r.findings, ...r.review].map((v) => v.code);

test('APA 7 reports only bibliography evidence', () => {
  const result = run('APA7', 'Ramos (2022) wrote this (Lee, 2021; Ramos, 2022, p. 5).', [
    other,
    ref,
  ]);
  assert.deepEqual(codes(result), []);
  assert.equal(result.entries, 2);
  assert.deepEqual(result, run('APA7', '', [other, ref]));
  assert.ok(!JSON.stringify(result).includes('Ramos'));
});
test('Arabic punctuation, Eastern digits and multilingual references', () => {
  const lines = [
    'يظهر ذلك (الحَسَن، ٢٠٢٣؛ Lee، ۲۰۲۱).',
    'قائمة المراجع',
    'الحسن، أحمد. (2023). مؤلف تجريبي. دار النشر.',
    other,
    'الملاحق',
    'نص إضافي',
  ].map(line);
  const result = auditReferences({ lines, format: 'DOCX' }, 'APA7');
  assert.equal(result.entries, 2);
  assert.deepEqual(codes(result), []);
});
test('only bibliography order is reported when citation spelling and years differ', () => {
  const r = run('APA7', '(Ramos, 2018; Smith, 2021)', [ref, other]);
  assert.deepEqual(codes(r), ['ORDER']);
  assert.equal(r.findings.length, 0);
});
test('APA bibliography checks are independent of ambiguous, absent or unmatched citations', () => {
  for (const style of ['APA6', 'APA7']) {
    const entries = [ref, ref.replace('synthetic', 'different')];
    const baseline = run(style, '', entries);
    assert.deepEqual(codes(baseline), []);
    for (const body of ['(Ramos, 2022)', '(Ramos, 2022b)', 'Ramos (2022)', '(Missing, 2021)']) {
      assert.deepEqual(run(style, body, entries), baseline);
    }
    for (const prop of ['linked', 'checked', 'matches', 'ambiguities', 'details'])
      assert.ok(!(prop in baseline));
  }
});
test('DOI case and repeated references, without contacting a DOI resolver', () => {
  const r = run('APA7', '(Ramos, 2022)', [
    ref + ' doi:10.1111/ABC.',
    other + ' https://doi.org/10.1111/abc',
  ]);
  assert.ok(codes(r).includes('DOI_REPEAT'));
  assert.ok(codes(r).includes('DOI_FORMAT'));
  assert.ok(codes(run('APA7', '(Ramos, 2022)', [ref + ' doi:10.bad'])).includes('DOI'));
  assert.equal(run('APA7', '(Ramos, 2022)', [ref, ref]).findings[0].code, 'DUPLICATE');
  assert.equal(run('APA7', '(Ramos, 2022)', [ref, ref], { format: 'PDF' }).findings.length, 0);
});
test('distinguish APA author thresholds by edition', () => {
  const authors = (n: number) =>
    Array.from({ length: n }, () => 'Ramos, J.').join(', ') + ' (2022). Title. Publisher.';
  assert.ok(codes(run('APA6', '(Ramos, 2022)', [authors(8)])).includes('AUTHORS'));
  assert.ok(!codes(run('APA7', '(Ramos, 2022)', [authors(20)])).includes('AUTHORS'));
  assert.ok(codes(run('APA7', '(Ramos, 2022)', [authors(21)])).includes('AUTHORS'));
});
for (const version of ['17', '18']) {
  test('Chicago ' + version + ' author-date detects APA punctuation', () => {
    const r = run('CHICAGO' + version + 'AD', '(Ramos 2022, 22)', [ref.replace('(2022)', '2022')]);
    assert.ok('matches' in r);
    assert.equal(r.matches, 1);
    assert.deepEqual(codes(r), []);
    const bad = run('CHICAGO' + version + 'AD', '(Ramos, 2022)', [ref]);
    assert.ok(codes(bad).includes('SEPARATOR'));
    assert.ok(codes(bad).includes('CHICAGO_DATE'));
  });
  test('Chicago ' + version + ' notes link by unique name only', () => {
    const style = 'CHICAGO' + version + 'NB';
    const notes = [line('John Ramos, A synthetic example, 21.', 3)];
    const r = run(style, '(Ramos, 2022)', [ref], { notes });
    assert.ok('matches' in r);
    assert.equal(r.checked, 1);
    assert.equal(r.linked, 1);
    assert.ok(codes(run(style, 'Text', [ref, ref], { notes })).includes('NOTE_LINK'));
    assert.ok(codes(run(style, 'Text', [ref], { format: 'PDF' })).includes('NOTES'));
  });
}
test('IEEE range, repeated citation, numbering and absent targets', () => {
  const refs = ['[1] ' + ref, '[2] ' + other, '[3] Sample book for testing, 2019.'];
  const r = run('IEEE', '[1]–[3] and [1]', refs);
  assert.ok('matches' in r);
  assert.equal(r.matches, 4);
  assert.equal(r.linked, 3);
  assert.deepEqual(codes(r), []);
  const bad = run('IEEE', '[2] [1] [9] [3-9999]', [refs[0]!, '[1] ' + other]);
  for (const code of ['RANGE', 'FIRST_USE', 'UNMATCHED', 'REPEATED_NUMBER'])
    assert.ok(codes(bad).includes(code));
});
test('MLA author-page pointers, including Arabic', () => {
  const r = auditReferences(
    {
      format: 'DOCX',
      lines: [
        '(Ramos 21) (حسن ٤٥)',
        'Works Cited',
        'Ramos, John. Sample Title. Press, 2022.',
        'حسن، سليم. العنوان. مطبعة، 2020.',
      ].map(line),
    },
    'MLA',
  );
  assert.ok('matches' in r);
  assert.equal(r.matches, 2);
  assert.deepEqual(codes(r), []);
});
test('no passing result for scans, missing sections, wrong profiles or unreadable lists', () => {
  assert.ok(
    codes(auditReferences({ lines: [], format: 'PDF', unread: 3 }, 'APA7')).includes('NO_LIST'),
  );
  assert.deepEqual(codes(run('APA7', 'Chapter 1', [ref])), []);
  assert.throws(() => run('OTHER', '(Ramos, 2022)', [ref]), /PROFILE/);
  assert.throws(() => run('APA7', 'x'.repeat(20000), [ref]), /LIMIT/);
});
test('join a wrapped PDF entry but stop at appendix', () => {
  const r = run(
    'APA7',
    '(Ramos, 2022)',
    ['Ramos, J. (2022).', 'A synthetic example.', 'Sample Press.', 'Appendix A', other],
    { format: 'PDF' },
  );
  assert.equal(r.entries, 1);
  assert.deepEqual(codes(r), []);
});

test('dates sharing one author, and separate Arabic and foreign sections', () => {
  const lines = [
    '(Ramos, 2022, 2023؛ حسن، ٢٠٢١)',
    'قائمة المراجع',
    'المراجع العربية',
    'حسن، أحمد. (2021). تجربة. دار النشر.',
    'المراجع الأجنبية',
    ref,
    ref.replace('2022', '2023'),
  ].map(line);
  const r = auditReferences({ lines, format: 'DOCX' }, 'APA7');
  assert.equal(r.entries, 3);
  assert.equal(r.coverage.dated, 3);
  assert.deepEqual(codes(r), []);
});
test('APA source elements and punctuation are suggestions only', () => {
  const r = run('APA7', '(Ramos, 2022)', ['Ramos, J. (2022) Title alone.']);
  assert.ok(codes(r).includes('APA_SOURCE'));
  assert.ok(codes(r).includes('APA_PERIOD'));
  assert.equal(r.findings.length, 0);
});
