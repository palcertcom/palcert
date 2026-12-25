import { expect, it } from 'vitest';
import { digitalChecks, observePage } from '../../formatting-pilot/src/digital.mjs';
import { checklist } from '../../formatting-pilot/src/checklist.mjs';

const rule = (ruleCode: string, outcome = 'INDETERMINATE') => ({
  ruleCode,
  outcome,
  evaluationMode: ruleCode.startsWith('PDF.INSET.') ? 'DETERMINISTIC' : 'MANUAL',
  severity: 'INFO',
  titleAr: ruleCode,
  guidanceAr: 'راجع البند.',
});
const ar = {
  code: 'REF1.AR.APA7.PDF.IUG.MASTER.CUR',
  version: '1.7',
  rules: [
    rule('FRONT.RESERVED'),
    rule('BODY.FONT'),
    rule('PAGE.MARGINS'),
    rule('PDF.INSET.LEFT', 'FAIL'),
    { ...rule('PAGE.WIDTH', 'PASS'), blocking: true },
  ],
};
const scan = {
  layout: {
    lang: 'ar',
    stats: { thirdPage: 'blank', measured: 10, eligible: 10 },
    findings: [{ code: 'inset1', pages: [2, 4] }],
    review: [],
  },
};
it('uses mirrored body measurements once and never treats an unmeasured font as success', () => {
  const result = checklist(ar, scan);
  expect(result.columns).toEqual(['مسلسل', 'البند', 'مطابق', 'غير مطابق', 'ملاحظة']);
  expect(result.totals).toEqual({ pass: 5, fail: 1, review: 1, na: 0 });
  expect(result.items).toContainEqual(
    expect.objectContaining({
      id: 'PDF.INSET.RIGHT',
      state: 'fail',
      note: expect.stringContaining('35'),
    }),
  );
  expect(result.items).toContainEqual(
    expect.objectContaining({ id: 'BODY.FONT', state: 'review' }),
  );
});
it('preserves mandatory failures, including custom rules with identical codes', () => {
  const r = checklist(
    { ...ar, rules: [{ ...rule('PDF.INSET.LEFT', 'FAIL'), blocking: true }] },
    scan,
  );
  expect(r.items).toContainEqual(expect.objectContaining({ id: 'PDF.INSET.LEFT', state: 'fail' }));
  const external = checklist({ ...ar, code: 'REF1.AR.APA7.PDF.OTHER.MASTER.CUR' }, scan);
  expect(external.items).toHaveLength(ar.rules.length);
  expect(external.items).toContainEqual(
    expect.objectContaining({ id: 'PDF.INSET.LEFT', state: 'fail' }),
  );
});
it('does not infer margin compliance from missing evidence', () => {
  const r = checklist(ar, {
    layout: { lang: 'ar', stats: { thirdPage: 'unknown' }, review: [], findings: [] },
  });
  expect(r.totals.pass).toBe(1);
  expect(r.totals.review).toBe(6);
});
it('only supplies legacy English dissertation items to the matching frozen version', () => {
  const data = {
    code: 'REF1.EN.APA7.PDF.IUG.PHD.ENG',
    version: '1.6',
    rules: [rule('PAGE.WIDTH', 'PASS')],
  };
  const r = checklist(data, {
    layout: { lang: 'en', stats: { thirdPage: 'marked' }, review: [], findings: [] },
  });
  expect(r.items).toContainEqual(expect.objectContaining({ id: 'FRONT.RESERVED', state: 'fail' }));
  expect(r.items).toContainEqual(
    expect.objectContaining({ id: 'ABSTRACT.AR.MIN', state: 'review' }),
  );
  expect(checklist({ ...data, version: '2.0' }, {}).items).toHaveLength(1);
  expect(() => checklist({ ...data, rules: [...data.rules, ...data.rules] }, {})).toThrow('RULES');
});

it('keeps the remedy for an off-center footer after the numbering pass', () => {
  const r = checklist(
    { ...ar, rules: [rule('NUMBER.PLACE')] },
    {
      layout: {
        lang: 'ar',
        stats: { centered: true },
        findings: [{ code: 'footer', pages: [7], title: 'ترقيم خارج الوسط' }],
      },
    },
  );
  expect(r.items).toContainEqual(
    expect.objectContaining({
      id: 'NUMBER.PLACE',
      state: 'fail',
      note: expect.stringMatching(/7.*وسّط/),
    }),
  );
});
it('measures ordered abstracts and never counts split Arabic glyphs as words', () => {
  const data = {
    code: 'REF1.EN.APA7.PDF.IUG.PHD.ENG',
    version: '1.6',
    rules: [rule('PAGE.WIDTH', 'PASS')],
  };
  for (const [words, expected] of [
    [0, 'review'],
    [199, 'review'],
    [200, 'pass'],
  ] as const) {
    const r = checklist(data, {
      abstracts: [
        { page: 4, language: 'EN', contained: true },
        { page: 5, language: 'AR', contained: true, words },
      ],
      layout: { lang: 'en', stats: { thirdPage: 'blank' } },
    });
    expect(r.items).toContainEqual(
      expect.objectContaining({ id: 'ABSTRACT.AR.MIN', state: expected }),
    );
    expect(r.items).toContainEqual(
      expect.objectContaining({ id: 'ABSTRACT.ORDER', state: 'pass' }),
    );
  }
});

it('returns one fail-closed decision in either locale and preserves institutional evidence', () => {
  const input = { code: 'OTHER', version: '1', rules: [rule('SIZE', 'PASS')] };
  expect(checklist(input, {}).verdict).toBe('اجتاز الفحص');
  expect(checklist(input, {}, 'en').verdict).toBe('Passed the check');
  for (const verdict of ['fail', 'review'])
    expect(checklist({ ...input, verdict }, {}).passed).toBe(false);
  for (const outcome of ['NOT_APPLICABLE', 'INDETERMINATE', 'FAIL']) {
    const report = checklist({ ...input, rules: [rule('SIZE', outcome)] }, {});
    expect(report.verdict).toBe('لم يجتز الفحص');
  }
});

it('omits external advisory items only on the matching guide and cannot override required rules', () => {
  const input = {
    ...ar,
    rules: [
      rule('PRINT.PAPER'),
      rule('ABSTRACT.TRANSLATION'),
      rule('BODY.FONT'),
      { ...rule('PRINT.MEDIA'), blocking: true },
    ],
  };
  const measurements = {
    ...scan,
    digital: { 'BODY.FONT': { state: 'pass' }, 'PRINT.MEDIA': { state: 'pass' } },
  };
  const report = checklist(input, measurements);
  expect(report.items.map((v: { id: string }) => v.id)).not.toContain('PRINT.PAPER');
  expect(report.items.map((v: { id: string }) => v.id)).not.toContain('ABSTRACT.TRANSLATION');
  expect(report.items).toContainEqual(expect.objectContaining({ id: 'BODY.FONT', state: 'pass' }));
  expect(report.items).toContainEqual(
    expect.objectContaining({ id: 'PRINT.MEDIA', state: 'review' }),
  );
  expect(report.passed).toBe(false);
  expect(checklist({ ...input, code: 'OTHER' }, measurements).items).toHaveLength(4);
  const wrong = checklist(input, { ...measurements, layout: { lang: 'en' } });
  expect(wrong.items).toContainEqual(expect.objectContaining({ id: 'BODY.FONT', state: 'review' }));
});

it('distinguishes a missing advisory tag from a successful reference check', () => {
  const input = { ...ar, rules: [rule('CITATION.REGION.PDF')] };
  expect(checklist(input, { ...scan, tagged: false }).items).toContainEqual(
    expect.objectContaining({ id: 'CITATION.REGION.PDF', state: 'na' }),
  );
  expect(checklist(input, { ...scan, tagged: null }).passed).toBe(false);
});

it('can pass a measured guide and fails on a measured violation or missing data', () => {
  const input = { ...ar, rules: [rule('BODY.FONT'), rule('PAGE.WIDTH', 'PASS')] };
  for (const state of ['pass', 'fail', 'review']) {
    const report = checklist(input, {
      layout: { ...scan.layout, findings: [] },
      digital: { 'BODY.FONT': { state } },
    });
    expect(report.passed).toBe(state === 'pass');
  }
});

it('reads the cover title independently from its author and exposes no name in the measurements', () => {
  const font = {
    commonObjs: { has: () => true, get: () => ({ name: 'ABCDEF+TimesNewRomanPS-BoldMT' }) },
  };
  const rows = [
    'Islamic University of Gaza',
    'Faculty of Engineering',
    'Graduate Studies',
    'Synthetic Dissertation',
    'By',
    'Example Researcher',
    'Supervised by',
    'Doctor of Philosophy',
  ];
  const items = rows.map((s, i) => ({
    s,
    x: 90,
    w: 280,
    y: 60 + i * 45,
    size: i === 3 ? 20 : 16,
    fontName: 'f',
  }));
  const digital = observePage(items, { width: 595, height: 842 }, { page: 1 }, font, []);
  const checks = digitalChecks([{ page: 1, digital }], {}, 'REF1.EN.APA7.PDF.IUG.PHD.ENG', null);
  expect(checks).toMatchObject({
    'COVER.TITLE.EN': { state: 'pass' },
    'COVER.AUTHOR': { state: 'pass' },
    'COVER.DEGREE': { state: 'pass' },
    'BODY.FONT': { state: 'review' },
  });
  expect(JSON.stringify(checks)).not.toContain('Example Researcher');
});

it('evaluates the mathematics guide without guessing missing approval from an image', () => {
  const cover = { page: 1, digital: { readable: true, cover: { university: true, phd: true } } };
  const abstract = { page: 2, digital: { readable: true, abstract: 'AR' } };
  const code = 'IUG.PDF.PHD.MATH.FRONT';
  const result = digitalChecks([cover, abstract], {}, code, null);
  expect(result).toMatchObject({
    'MATH.COVER': { state: 'pass' },
    'MATH.ABSTRACT': { state: 'pass' },
    'MATH.DECISION': { state: 'na' },
  });
  expect(
    digitalChecks([cover, abstract, { page: 4, digital: { readable: false } }], {}, code, null),
  ).toMatchObject({ 'MATH.DECISION': { state: 'review' } });
});
