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
  page(2, { letter: 'أ', index: true, rows: [{ printed: '1', target: 4 }] }),
  page(3, { blank: true, thin: true, margins: null, arabic: 0, hasContent: false }),
  page(4, { letter: '1', intro: true, ...changes }),
];
test('the three outcomes apply to formatting checks alone', () => {
  assert.equal(decide(sample(), true).verdict, 'pass');
  assert.equal(decide(sample({ thin: true }), true).verdict, 'review');
  assert.equal(decide(sample({ margins: [20, 25, 30, 30] }), true).verdict, 'fail');
  assert.equal(decide(sample({ margins: [20, 25, 30, 30] }), true).stats.marginPages, 1);
  assert.equal(decide(sample(), false).verdict, 'review');
  assert.equal(decide([page(1)], true).verdict, 'fail');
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

import { predict, propose, verified } from './src/placement.mjs';

function drift(lang = 'ar') {
  const ar = lang === 'ar';
  const pages = sample({ margins: ar ? [26, 42, 34, 40] : [42, 26, 34, 40], offset: ar ? -5 : 5 });
  for (const p of pages) {
    p.proof = {
      scale: 2.5,
      footer: 18,
      w: 1489,
      h: 2105,
      box: [200, 240, 1210, 1970],
      text: 'text',
      pixels: 'ink',
      annotated: false,
    };
    if (!ar) {
      p.latin = 800;
      p.arabic = 0;
      p.margins = p.page === 4 ? p.margins : [36, 31, 31, 31];
    }
  }
  return { pages, r: decide(pages, ar) };
}
test('the local model infers opposite corrections for displaced writing areas', () => {
  assert.ok(predict(-4, 7, -5) > 4);
  assert.ok(predict(7, -4, 5) < -4);
  for (const lang of ['ar', 'en']) {
    const before = drift(lang);
    const moves = propose(before.pages, before.r);
    assert.equal(moves.length, 1);
    assert.equal(moves[0].page, 4);
    assert.equal(Math.sign(moves[0].x), lang === 'ar' ? 1 : -1);
    assert.equal(moves[0].y, 0);
  }
});
test('reject infeasible, annotated, nonstandard and incomplete layouts', () => {
  for (const change of [
    { margins: [29, 33, 33, 38] },
    { a4: false },
    { proof: null },
    { separator: true },
    { thin: true },
  ]) {
    const { pages, r } = drift();
    Object.assign(pages[3], change);
    assert.deepEqual(propose(pages, r), []);
  }
  const { pages, r } = drift();
  pages[3].proof.annotated = true;
  assert.deepEqual(propose(pages, r), []);
});
test('do not move the footer too close to the page edge', () => {
  const { pages } = drift();
  const p = pages[3];
  p.margins = [35, 36, 25, 46];
  p.offset = 0;
  const r = decide(pages, true);
  assert.ok(propose(pages, r)[0].y > 0);
  p.proof.footer = 11;
  assert.deepEqual(propose(pages, r), []);
});
test('recheck requires improvement with stable text, pixels, footer and index evidence', () => {
  const before = drift(),
    plan = propose(before.pages, before.r);
  const pages = structuredClone(before.pages);
  const p = pages[3];
  p.margins = [31, 37, 34, 40];
  p.offset = 0;
  p.proof.box = p.proof.box.map((n, i) => (i % 2 ? n : n + plan[0].x));
  const after = { pages, r: decide(pages, true) };
  assert.equal(after.r.verdict, 'pass');
  assert.ok(verified(before, after, plan));
  assert.ok(!verified(before, before, plan));
  for (const mutate of [
    (x) => (x.pages[3].proof.text = 'other'),
    (x) => (x.pages[0].proof.pixels = 'other'),
    (x) => x.pages[3].proof.box[0]++,
    (x) => (x.pages[3].letter = '2'),
    (x) => x.r.stats.matched--,
    (x) => x.r.review.push({ code: 'scan', pages: [2] }),
    (x) => x.r.findings.push({ code: 'caption', pages: [4] }),
    (x) => x.pages.pop(),
  ]) {
    const trial = structuredClone(after);
    mutate(trial);
    assert.equal(verified(before, trial, plan), false);
  }
});

test('a visibly blank third physical sheet is required in both languages', () => {
  for (const ar of [true, false]) {
    const pages = sample();
    if (!ar)
      for (const p of pages) {
        p.latin = p.arabic;
        p.arabic = 0;
      }
    const blank = decide(pages, ar);
    assert.equal(blank.stats.thirdPage, 'blank');
    assert.ok(!blank.review.some((r) => r.code === 'scan' && r.pages.includes(3)));
    for (const t of [
      { letter: 'II', thin: true },
      { thin: false },
      { thin: true, arabic: 0, latin: 0 },
    ]) {
      Object.assign(pages[2], t, { blank: false });
      const r = decide(pages, ar);
      assert.equal(r.verdict, 'fail');
      assert.deepEqual(r.findings.find((row) => row.code === 'thirdMarked').pages, [3]);
    }
    const short = decide(pages.slice(0, 2), ar);
    assert.equal(short.verdict, 'fail');
    assert.equal(short.findings[0].code, 'thirdMissing');
  }
});
test('missing evidence is reviewed and later blank sheets are still checked', () => {
  const pages = sample();
  delete pages[2].blank;
  assert.equal(decide(pages, true).verdict, 'review');
  pages[2].blank = true;
  pages.push(page(5, { thin: true, letter: '2' }));
  assert.deepEqual(decide(pages, true).review.find((r) => r.code === 'scan').pages, [5]);
});
test('never move or erase content on the third sheet to satisfy the rule', () => {
  const { pages } = drift();
  Object.assign(pages[2], { ...pages[3], page: 3, blank: false, letter: 'ب' });
  const r = decide(pages, true);
  assert.ok(r.findings.some((t) => t.code === 'thirdMarked'));
  assert.ok(propose(pages, r).every((m) => m.page !== 3));
});
test('an unprinted third sheet can be counted in the preliminary sequence', () => {
  for (const sequence of [
    ['ب', 'ت'],
    ['ت', 'ث'],
  ]) {
    const pages = [
      page(1),
      page(2, { letter: 'أ' }),
      page(3, { blank: true, thin: true }),
      page(4, { letter: sequence[0] }),
      page(5, { letter: sequence[1], index: true, rows: [{ printed: '1', target: 6 }] }),
      page(6, { letter: '1', intro: true }),
    ];
    assert.equal(decide(pages, true).verdict, 'pass');
    pages[4].letter = 'ي';
    assert.ok(decide(pages, true).findings.some((row) => row.code === 'letters'));
  }
});
