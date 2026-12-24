import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, summarize, viewportBounds } from './src/analyze.mjs';
import { ranges, metrics, renderReport } from './src/report.mjs';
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

import { incorporate, consistent } from './src/engine.mjs';

function engineResult(extra = {}) {
  return {
    sha256: 'a'.repeat(64),
    profile: 'IUG_AR_PDF_LAYOUT_V1',
    status: 'REVIEW_REQUIRED',
    pages: 4,
    issues: {},
    checked: 1,
    matched: 1,
    reviews: 0,
    inferred: 0,
    countDividers: true,
    numbering: 'MATCH',
    conflicts: [],
    dividers: [],
    ...extra,
  };
}

test('an aggregate review cannot certify or override a missing third sheet', () => {
  const local = decide(sample(), true);
  const result = engineResult();
  assert.equal(incorporate(local, result, result.sha256).verdict, 'review');
  const finding = engineResult({ issues: { THIRD_PAGE_NOT_BLANK: [3] } });
  assert.equal(incorporate(local, finding, result.sha256).verdict, 'fail');
  assert.equal(local.verdict, 'pass');
});

test('the stage refuses conflicting file, language, page and finding evidence', () => {
  const local = decide(sample(), true);
  for (const change of [
    { pages: 6 },
    { sha256: 'b'.repeat(64) },
    { profile: 'IUG_EN_PDF_LAYOUT_V1' },
    { matched: 2 },
    { issues: { UNKNOWN: [2] } },
    { issues: { INDEX_PAGE: [5] } },
  ]) {
    assert.throws(() => incorporate(local, engineResult(change), 'a'.repeat(64)), /ENGINE/);
  }
});

test('the recheck refuses new engine findings and policy or coverage changes', () => {
  const local = decide(sample(), true);
  const evaluate = (data) => incorporate(local, engineResult(data), 'a'.repeat(64)).engine;
  const prior = evaluate({ issues: { VISIBLE_INSET: [4] } });
  assert.ok(consistent(prior, evaluate({})));
  for (const change of [
    { issues: { VISIBLE_INSET: [2] } },
    { countDividers: false },
    { checked: 2 },
    { dividers: [4] },
    { conflicts: [2] },
    { reviews: 1 },
    { numbering: 'MISMATCH' },
  ]) {
    assert.ok(!consistent(prior, evaluate(change)));
  }
  assert.ok(!consistent(prior, null));
});

test('PDF index links use both viewport corners with crop offsets and inverted y', () => {
  const viewport = { convertToViewportPoint: (x, y) => [x - 20, 820 - y] };
  const bounds = { top: 100, bottom: 130, left: 21, right: 65 };
  assert.deepEqual(viewportBounds(viewport, [41, 690, 85, 720]), bounds);
  assert.deepEqual(viewportBounds(viewport, [85, 720, 41, 690]), bounds);
});
test('keep an unmatched entry trace without guessing its number or changing the verdict', () => {
  const pages = sample({ letter: null, separator: true });
  pages[1].rows = [{ printed: '1', target: 4, linkNo: 7, top: 191, bottom: 203 }];
  const r = decide(pages, true);
  assert.equal(r.stats.indexDetails[0].reason, 'footer');
  assert.equal(r.stats.indexDetails[0].linkNo, 7);
  assert.equal(r.stats.indexDetails[0].target, 4);
  assert.equal(r.stats.matched, 0);
  assert.equal(r.verdict, 'review');
  pages[1].rows[0].target = null;
  assert.equal(decide(pages, true).stats.indexDetails[0].reason, 'link');
});
test('unknown line, wrapped row and readable row keep distinct link positions', () => {
  const items = [
    { s: 'Table of Contents', x: 100, y: 110, w: 150, size: 16 },
    { s: '2', x: 487, y: 200, w: 7, size: 12 },
  ];
  const links = [
    { top: 116, bottom: 137, target: 4 },
    { top: 155, bottom: 170, target: 5 },
    { top: 187, bottom: 205, target: 5 },
  ];
  const p = summarize(items, links, { width: 595, height: 842 }, 2, false, () => ({
    ink: null,
    center: null,
  }));
  assert.equal(p.unread, 1);
  assert.equal(p.unreadRows[0].linkNo, 1);
  assert.equal(p.rows[0].linkNo, 3);
  assert.equal(p.rows[0].printed, '2');
});
test('no mandatory declaration entry or cover and declaration numbers, but check links if present', () => {
  const en = (n, values = {}) =>
    page(n, { arabic: 0, latin: 800, margins: [36, 31, 31, 31], ...values });
  const pages = [
    en(1),
    en(2),
    en(3, { blank: true, hasContent: false, thin: true, margins: null }),
    en(4, { arabic: 560 }),
    en(5, { index: true, rows: Array.from({ length: 176 }, () => ({ printed: '1', target: 6 })) }),
    en(6, { letter: '1', intro: true }),
  ];
  const result = decide(pages, false);
  assert.equal(result.stats.matched, 176);
  assert.equal(result.stats.links, 176);
  assert.equal(result.verdict, 'pass');
  pages[1].letter = 'I';
  pages[4].rows.unshift({ printed: 'I', target: 2 });
  assert.equal(decide(pages, false).verdict, 'pass');
  pages[1].letter = null;
  assert.equal(decide(pages, false).verdict, 'review');
  assert.equal(decide(pages, false).stats.unverified, 1);
});

test('combined report continues the footer count across platform and layout sections', async () => {
  const footers = [];
  const ctx = {
    scale() {},
    fillRect() {},
    fillText(text) {
      if (/^2026-01-01\s+\|/.test(text)) footers.push(Number(text.split('|')[1]));
    },
    measureText(text) {
      return { width: text.length * 8 };
    },
  };
  const previous = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      getContext: () => ctx,
      toBlob: (receive) => receive(new globalThis.Blob(['image'])),
    }),
  };
  try {
    const r = decide(sample(), true);
    const account = {
      account: true,
      verdict: 'review',
      headline: 'Test',
      name: 'Sample',
      date: '2026-01-01',
      summary: 'Summary',
      standard: 'Draft',
      subtitle: 'Word',
      id: 'sample',
      hash: 'a'.repeat(64),
      findings: [],
      review: [],
      stats: { corrections: [] },
      metrics: [],
    };
    await renderReport(r, 'Layout', account.date, [], account);
    assert.ok(footers.length >= 2);
    assert.deepEqual(
      footers,
      footers.map((_, i) => i + 1),
    );
  } finally {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  }
});

import { pdfAudit } from './src/reference-reader.mjs';
test('PDF citations are read once from the selected language and style without retaining the text', () => {
  for (const style of [
    'APA6',
    'APA7',
    'CHICAGO17AD',
    'CHICAGO18AD',
    'CHICAGO17NB',
    'CHICAGO18NB',
    'IEEE',
    'MLA',
  ]) {
    const audit = pdfAudit(style, 'English · ' + style);
    for (const [i, str] of [
      '(Ramos, 2022)',
      'References',
      'Ramos, J. (2022). A synthetic example. Sample Press.',
    ].entries()) {
      audit.collect([{ str, transform: [1, 0, 0, 1, 1, 3], height: 11, hasEOL: true }], i + 1);
    }
    const result = audit.finish();
    assert.equal(result.style, style);
    if (style === 'APA7') assert.equal(result.matches, 1);
    assert.ok(!JSON.stringify(result).includes('Ramos'));
  }
  const bad = pdfAudit('APA7', 'Arabic');
  bad.collect([{ str: 'a'.repeat(17000), transform: [1, 0, 0, 1, 1, 3], height: 11 }], 1);
  assert.equal(bad.finish().unavailable, true);
});

test('a stable hanging indent joins continuation surnames and dates across PDF pages in both directions', () => {
  for (const rtl of [true, false]) {
    const a = pdfAudit('APA7', 'APA 7');
    let n = 0;
    function send(str, indent) {
      const x = rtl ? 360 - indent : 50 + indent;
      a.collect([{ str, width: 180, height: 11, transform: [1, 0, 0, 1, x, 40] }], ++n);
    }
    send(rtl ? 'المراجع' : 'References', 0);
    for (const name of rtl ? ['خليل', 'صالح', 'علي'] : ['Baker', 'Ramos', 'Wilson']) {
      send(name + ', A., B. &', 0);
      send(rtl ? 'يوسف، م. (2020).' : 'Smith, J. (2020). A title.', 24);
      send(rtl ? 'دار النشر.' : 'Publisher.', 24);
    }
    const report = a.finish();
    assert.equal(report.entries, 3);
    assert.equal(
      report.review.some((x) => x.code === 'DATE'),
      false,
    );
  }
});
test('flat PDF references do not need indentation', () => {
  const a = pdfAudit('APA7', 'APA 7');
  for (const str of [
    'References',
    ...['A', 'B', 'C', 'D', 'E', 'F'].map((n) => n + ', A. (2020). Sample. Publisher.'),
  ]) {
    a.collect([{ str, width: 220, height: 12, transform: [1, 0, 0, 1, 70, 40] }], 1);
  }
  assert.equal(a.finish().entries, 6);
});
