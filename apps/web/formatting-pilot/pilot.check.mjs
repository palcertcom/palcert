import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, summarize } from './src/analyze.mjs';
import { ranges, metrics } from './src/report.mjs';
import { example } from './src/pdf.mjs';

function page(page, values = {}) {
  return {
    page,
    arabic: 800,
    latin: 0,
    letter: null,
    offset: 0,
    a4: true,
    caps: [],
    arTables: 0,
    rows: [],
    unread: 0,
    hasContent: true,
    margins: [31, 36, 31, 31],
    ...values,
  };
}
const sample = (changes = {}) => [
  page(1),
  page(2, { letter: 'أ', index: true, rows: [{ printed: '1', target: 3 }] }),
  page(3, { letter: '1', intro: true, ...changes }),
];
test('the three outcomes apply to formatting checks alone', () => {
  assert.equal(decide(sample(), true).verdict, 'pass');
  assert.equal(decide(sample({ thin: true }), true).verdict, 'review');
  assert.equal(decide(sample({ margins: [20, 25, 30, 30] }), true).verdict, 'fail');
  assert.equal(decide(sample({ margins: [20, 25, 30, 30] }), true).stats.marginPages, 1);
  assert.equal(decide(sample(), false).verdict, 'review');
  assert.equal(decide([page(1)], true).verdict, 'review');
  assert.equal(decide(sample({ letter: '0' }), true).verdict, 'review');
  assert.equal(decide(sample({ letter: null }), true).verdict, 'review');
});
test('unreadable links and dividers are not confirmed mistakes', () => {
  const pages = sample();
  pages[1].rows[0].target = null;
  const r = decide(pages, true);
  assert.equal(r.stats.unverified, 1);
  assert.equal(r.verdict, 'review');
  assert.equal(decide(sample({ separator: true }), true).stats.marginPages, 0);
});
test('an English list entry can have both a colon and separately positioned digits', () => {
  const item = (s, x, w, size = 12) => ({ s, x, w, y: 200, size });
  const row = summarize(
    [item('Table (1.1): ...', 110, 280), item('1', 489, 5), item('0', 494, 5), item('3', 499, 5)],
    [{ top: 188, bottom: 205, left: 110, right: 220, target: 4 }],
    { width: 595, height: 842 },
    2,
    false,
    () => ({ ink: null, center: null }),
  );
  assert.equal(row.rows[0].printed, '103');
  assert.deepEqual(row.caps, []);
});
test('ignore hidden counters inside caption labels', () => {
  const items = [
    ['Table', 100, 11],
    ['9', 123, 1],
    ['(4.2):', 124, 11],
  ].map(([s, x, size]) => ({ s, x, size, y: 250, w: 22 }));
  const row = summarize(items, [], { width: 595, height: 842 }, 5, false, () => ({
    ink: null,
    center: null,
  }));
  assert.equal(row.caps[0].id, 'table 4.2');
  assert.equal(row.caps[0].size, 11);
});
test('unavailable measurements do not become zero percent passes', () => {
  assert.equal(metrics(decide([page(1)], true))[0][0], 'غير متاح');
  assert.equal(ranges([1, 2, 3, 5, 6]), '1–3، 5–6');
});
test('sample is an actual local PDF', async () => {
  assert.match(await example().text(), /^%PDF-1.4[\s\S]*%%EOF/);
});
