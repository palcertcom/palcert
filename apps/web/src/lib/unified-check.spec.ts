import { expect, it } from 'vitest';
import {
  pdfReferenceCollector,
  structuredText,
  captionParts,
} from '../../formatting-pilot/src/pdf-structure.mjs';
import { auditReferences } from '../../formatting-pilot/src/reference-audit.mjs';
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

it('reads nested table paragraphs and distinguishes each advisory tag from a generic tag tree', () => {
  const tree = {
    role: 'TH',
    children: [{ role: 'P', children: [{ id: 'a' }] }, { role: 'Reference' }],
  };
  const items = [
    { type: 'beginMarkedContentProps', id: 'a' },
    { str: 'Reference' },
    { type: 'endMarkedContent' },
  ];
  const parsed = structuredText(items, tree);
  expect(parsed.raw).toMatchObject([{ semantics: { cell: true, paragraph: 1 } }]);
  expect(parsed.structure).toMatchObject({ complete: true, entry: false, citation: true });
  expect(structuredText(items, null).structure.complete).toBe(false);
  expect(structuredText(items, { role: 'P' }).structure.complete).toBe(false);
  const rules = [rule('CITATION.REGION.PDF'), rule('CITATION.TARGET.PDF')];
  const measurements = { tagged: true, semanticTags: parsed.structure };
  expect(checklist({ ...ar, rules }, measurements).items.slice(-2)).toMatchObject([
    { state: 'na' },
    { state: 'review' },
  ]);
  for (const required of [{ blocking: true }, { requiresReview: true }, { severity: 'MAJOR' }]) {
    expect(
      checklist(
        { ...ar, rules: [{ ...rule('CITATION.REGION.PDF'), ...required }] },
        measurements,
      ).items.at(-1)?.state,
    ).toBe('review');
  }
  expect(
    checklist({ ...ar, rules: [rule('CITATION.REGION.PDF', 'FAIL')] }, measurements).totals.fail,
  ).toBe(1);
});

it('identifies Arabic and English captions and list entries without counting references in prose', () => {
  for (const text of [
    'Figure 4.2 illustrates results',
    'Table (2.4) summarizes data',
    'الشكل (٢.٣) يوضح المثال',
    'Table (2.1: Caption',
  ])
    expect(captionParts(text)).toBeNull();
  expect(captionParts('Figure (3.4): Result')?.id).toBe('figure 3.4');
  expect(captionParts('جدول (٢.١): نتائج')?.id).toBe('table 2.1');
  expect(captionParts('Table 2.1 caption', true)?.id).toBe('table 2.1');
  expect(captionParts('Figure 2.3 .... 10', false, true)?.id).toBe('figure 2.3');
});

const observed = (
  rows: { s: string; size?: number; semantics?: object; x?: number; y?: number }[],
) =>
  observePage(
    rows.map((r, i) => ({ x: 98, w: 400, y: 96 + i * 21, size: 12, fontName: 'f', ...r })),
    { width: 595, height: 842 },
    { page: 2 },
    { commonObjs: { has: () => true, get: () => ({ name: 'TimesNewRoman-Bold', bold: true }) } },
    [],
  );
const prose = 'A full line of ordinary body prose for the text measurement example.';
const checkBody = (observations: ReturnType<typeof observed>[]) =>
  digitalChecks(
    observations.map((digital, i) => ({ page: i + 1, digital })),
    { start: 1, end: observations.length + 1 },
    'REF1.EN.APA7.PDF.IUG.PHD.ENG',
    null,
  );

it('separates tables, notes, headings and lists without suppressing bad body sizes or indents', () => {
  const d = observed([
    { s: prose, size: 9, semantics: { cell: true } },
    { s: 'Note: ' + prose, size: 10 },
    { s: prose, size: 14, semantics: { heading: 'H1' } },
    { s: prose, size: 10, semantics: { list: true } },
    { s: prose, x: 116, size: 11, semantics: { paragraph: 5 } },
    { s: prose, semantics: { paragraph: 5 } },
    { s: prose, semantics: { paragraph: 5 } },
  ]);
  expect(d.prose).toHaveLength(3);
  expect(d.cells).toEqual([9]);
  expect(d.blocks).toMatchObject([{ indent: 18 }]);
  expect(checkBody([d])).toMatchObject({
    'BODY.SIZE': { state: 'fail' },
    'BODY.INDENT': { state: 'fail' },
  });
  expect(checkBody([observed([{ s: prose, x: 126 }, { s: prose }])])).toMatchObject({
    'BODY.INDENT': { state: 'pass' },
  });
});
it('does not infer a new paragraph from a page break when the previous page ends in text', () => {
  const next = observed([
    { s: prose, semantics: { paragraph: 1 } },
    { s: prose, semantics: { paragraph: 1 } },
  ]);
  expect(checkBody([observed([{ s: prose, y: 730 }]), next])).toMatchObject({
    'BODY.INDENT': { state: 'review' },
  });
  expect(checkBody([observed([{ s: 'Chapter 2', size: 14 }]), next])).toMatchObject({
    'BODY.INDENT': { state: 'fail' },
  });
});
it('retains standalone chapter errors but ignores a matching repeated divider', () => {
  const title = (s: string, size: number) => observed([{ s, size, x: 104 }]);
  const chapters = (next: string) =>
    digitalChecks(
      [
        { page: 1, separator: true, digital: title('Chapter 2', 36) },
        { page: 2, digital: title(next, 14) },
      ],
      { start: 1, end: 3 },
      'REF1.EN.APA7.PDF.IUG.PHD.ENG',
      null,
    );
  expect(chapters('Chapter 2')).toMatchObject({ 'HEAD.CHAPTER': { state: 'pass' } });
  expect(chapters('Chapter 3')).toMatchObject({ 'HEAD.CHAPTER': { state: 'fail' } });
  expect(observed([{ s: 'Chapter 2 describes related studies.' }])).toMatchObject({
    chapter: null,
  });
});
it('keeps direct quotations separate from search terms and program literals', () => {
  expect(observed([{ s: '“systematic search” AND “analysis”' }]).quotations).toBe(0);
  expect(observed([{ s: 'H("key" || value)' }]).quotations).toBe(0);
  expect(observed([{ s: 'Lee (2022) states “too short”.' }]).quotations).toBe(1);
  expect(observed([{ s: '“short”', semantics: { quoted: true } }]).quotations).toBe(1);
  expect(observed([{ s: '“a full direct quote here” (Lee, 2022, p. 42)' }]).locators).toBe(1);
});

const pdfAudit = (texts: string[]) =>
  auditReferences(
    {
      format: 'PDF',
      lines: texts.map((text, i) => ({
        text,
        where: 'صفحة 1',
        page: 1,
        y: 700 - 20 * i,
        height: 12,
        cell: text === 'Reference',
      })),
    },
    'APA7',
  );
it('uses entry boundaries for spacing, ignores column labels and joins DOI suffixes only when wrapped', () => {
  const data = (suffix: string) =>
    pdfAudit([
      'Reference',
      '(Able, 2020; Baker, 2021)',
      'References',
      'Able, L. (2020). Paper. Journal. https://doi.org/10.1234/978-',
      '123-1',
      'Baker, R. (2021). Book. Press. https://doi.org/10.1234/978-',
      suffix,
    ]);
  const distinct = data('123-2');
  expect(distinct.entries).toBe(2);
  expect(distinct.coverage).toMatchObject({ dois: 2, gaps: [{ gap: 20, size: 12 }] });
  expect(distinct.review).not.toContainEqual(expect.objectContaining({ code: 'SECTIONS' }));
  expect(JSON.stringify(distinct)).not.toMatch(/978-|DOI_REPEAT|Able|Baker/);
  expect(JSON.stringify(data('123-1'))).toContain('DOI_REPEAT');
});
it('uses initials and coauthors for a unique match and leaves collisions unresolved', () => {
  const run = (c: string) =>
    pdfAudit([
      c,
      'References',
      'Doe, H., Jones, R., & Gray, E. (2020). Title. Journal.',
      'Doe, R., Green, P., & Lane, F. (2020). Title. Journal.',
    ]);
  expect(run('(Doe et al., 2020)')).toMatchObject({
    checked: 1,
    matches: 0,
    ambiguities: [{ ids: [1, 2], pages: [1] }],
  });
  expect(run('(H. Doe et al., 2020; Doe, Green, et al., 2020)')).toMatchObject({
    checked: 2,
    matches: 2,
    linked: 2,
  });
  expect(run('(Z. Doe et al., 2020)').matches).toBe(0);
});
it('matches wrapped and group authors but never interprets a fraction as a citation', () => {
  const a = pdfAudit([
    '(a test of 1/1000) (Lab Group (North), n.d.; Diaz-',
    'Perez, 2019)',
    'References',
    'Diaz-Perez, H. (2019). Article. Journal.',
    'Lab Group (North). (n.d.). Notes. Press.',
  ]);
  expect(a).toMatchObject({
    checked: 2,
    matches: 2,
    linked: 2,
    coverage: { names: 2, sortedPairs: 1 },
  });
});
it('compares compound surnames letter by letter and detects real out-of-order entries', () => {
  const lead = 'de Zee, Q. (2020). Book. Press.',
    next = 'Deb, R. (2021). Paper. Journal.';
  expect(JSON.stringify(pdfAudit(['References', lead, next]))).toContain('ORDER');
  expect(JSON.stringify(pdfAudit(['References', next, lead]))).not.toContain('ORDER');
});

it('reconstructs a citation only inside its own PDF cell, including cells on the same baseline', () => {
  const run = (cellId: number, page: number, y: number) => {
    const reader = pdfReferenceCollector();
    const token = (str: string, id: number, baseline: number) => ({
      str,
      transform: [1, 0, 0, 1, 45, baseline],
      width: 85,
      height: 10,
      semantics: { paragraph: 3, cell: true, cellId: id },
    });
    const a = token('(Forest &', 1, 430),
      b = token('Hill, 2022)', cellId, y);
    if (page === 1) reader.collect([a, b], 1);
    else {
      reader.collect([a], 1);
      reader.collect([b], page);
    }
    reader.collect(
      ['References', 'Forest, H., & Hill, B. (2022). Islands. Press.'].map((str, i) => ({
        ...token(str, 1, 600 - i * 14),
        semantics: { paragraph: i + 1 },
      })),
      3,
    );
    return auditReferences(reader.data(), 'APA7');
  };
  expect(run(1, 1, 415)).toMatchObject({ checked: 1, matches: 1 });
  expect(run(2, 1, 415).checked).toBe(0);
  expect(run(2, 1, 430).checked).toBe(0);
  expect(run(1, 2, 415).checked).toBe(0);
});

const alternatives = [
  'Lane, A. B., Ellis, F., Turner, K., & Howe, W. (2021). Coastal migration. Review.',
  'Lane, A. C., Ellis, F., Gray, J., & Howe, W. (2021). Soil nutrients. Review.',
];
it('uses multi-letter initials, additional coauthors and the original order of the list', () => {
  for (const entries of [alternatives, [...alternatives].reverse()]) {
    for (const text of [
      '(A. B. Lane et al., 2021; A. C. Lane et al., 2021)',
      'Lane, Ellis, Turner, et al. (2021) and Lane, Ellis, Gray, et al. (2021)',
    ]) {
      expect(pdfAudit([text, 'References', ...entries])).toMatchObject({
        matches: 2,
        checked: 2,
        linked: 2,
        ambiguities: [],
      });
    }
    expect(pdfAudit(['(A. Lane et al., 2021)', 'References', ...entries]).matches).toBe(0);
    expect(pdfAudit(['(A. Z. Lane et al., 2021)', 'References', ...entries]).matches).toBe(0);
  }
});
it('shows per-occurrence hints but never counts title overlap as verified evidence', () => {
  const a = pdfAudit([
    'Coastal migration (Lane et al., 2021). Soil nutrients (Lane et al., 2021).',
    'References',
    ...alternatives,
    'Tree, B. (2022). Rain. Press.',
  ]);
  expect(a).toMatchObject({
    checked: 2,
    matches: 0,
    linked: 0,
    unresolvedEntries: [3],
    ambiguousEntries: [1, 2],
    ambiguities: [
      {
        count: 2,
        hints: [
          { page: 1, index: 1, entry: 1 },
          { page: 1, index: 2, entry: 2 },
        ],
      },
    ],
  });
  expect(JSON.stringify(a)).not.toMatch(/Lane|Coastal|nutrients/iu);
  const tie = pdfAudit([
    'Coastal migration and soil nutrients (Lane et al., 2021)',
    'References',
    ...alternatives,
  ]);
  expect(tie.ambiguities).toMatchObject([{ hints: [] }]);
});
it('uses distinct year suffixes and keeps an incomplete year unresolved', () => {
  const entries = ['Green, D. (2022a). Rain. Press.', 'Green, D. (2022b). Snow. Press.'];
  expect(pdfAudit(['(Green, 2022a, b)', 'References', ...entries])).toMatchObject({
    linked: 2,
    checked: 2,
    matches: 2,
  });
  expect(pdfAudit(['(Green, 2022)', 'References', ...entries])).toMatchObject({
    linked: 0,
    checked: 1,
    matches: 0,
    ambiguousEntries: [1, 2],
  });
  expect(pdfAudit(['(Green, 2022a)', 'References', ...entries])).toMatchObject({
    linked: 1,
    relatedEntries: [2],
  });
});
it('uses only explicit unique organization abbreviations', () => {
  const a = 'Ocean Data Office. (2018). Notes. Press.';
  const b = 'Open Data Office. (2018). Article. Press.';
  expect(pdfAudit(['(Ocean Data Office [ODO], 2018). (ODO, 2018)', 'References', a])).toMatchObject(
    { matches: 2, linked: 1, checked: 2 },
  );
  expect(pdfAudit(['(ODO, 2018)', 'References', a]).matches).toBe(0);
  expect(
    pdfAudit([
      '(Ocean Data Office [ODO], 2018). (ODO, 2018). (Open Data Office [ODO], 2018)',
      'References',
      a,
      b,
    ]),
  ).toMatchObject({ matches: 2, checked: 3 });
});
it('disambiguates Arabic initials and treats unrelated names as unrelated', () => {
  const source = [
    'المراجع',
    'سالم، م.، علي، ف.، و زيد، ك. (٢٠٢٠). الزراعة. مجلة.',
    'سالم، ن.، علي، ف.، و زيد، ك. (٢٠٢٠). الإدارة. مجلة.',
  ];
  expect(pdfAudit(['(م. سالم وآخرون، ٢٠٢٠؛ ن. سالم وآخرون، ٢٠٢٠)', ...source])).toMatchObject({
    checked: 2,
    matches: 2,
    linked: 2,
  });
  expect(pdfAudit(['(سالم وآخرون، ٢٠٢٠)', ...source]).matches).toBe(0);
});
it('keeps the page locator with its own tagged footnote in non-APA guides', () => {
  const notes = (paragraph: number) =>
    observed([
      { s: '1. اسم المؤلف، عنوان الكتاب', size: 10, y: 690, semantics: { paragraph: 4 } },
      { s: 'ص 23', size: 10, y: 704, semantics: { paragraph } },
    ]);
  expect(notes(4).notesWithoutLocator).toBe(0);
  expect(notes(5).notesWithoutLocator).toBe(1);
});
it('preserves IEEE numbering without applying author-year rules', () => {
  const a = auditReferences(
    {
      format: 'PDF',
      lines: ['Read [1–2].', 'References', '[1] Example One, 2018.', '[2] Example Two, 2019.'].map(
        (text) => ({ text, where: 'p. 1' }),
      ),
    },
    'IEEE',
  );
  expect(a).toMatchObject({ checked: 2, linked: 2, matches: 2, ambiguities: [] });
});

it('keeps nested narrative dates and parenthesized organization names distinct', () => {
  const author = 'Ramos, M. (2022). Article. Press.';
  const other = 'Ellis, N. (2021). Article. Press.';
  const institute = 'Lab Group (North). (2020). Study. Press.';
  expect(pdfAudit(['(see Ramos (2022) for details)', 'References', author])).toMatchObject({
    checked: 1,
    matches: 1,
    linked: 1,
  });
  expect(
    pdfAudit([
      '(see Ramos (2022, p. 8) and Ellis (2021); Lab Group (North), 2020)',
      'References',
      other,
      institute,
      author,
    ]),
  ).toMatchObject({ checked: 3, matches: 3, linked: 3 });
  expect(
    pdfAudit([
      '(راجع سالم (٢٠٢١) للمزيد؛ كريم، ٢٠٢٠)',
      'المراجع',
      'سالم، م. (٢٠٢١). ورقة. مجلة.',
      'كريم، ف. (٢٠٢٠). بحث. مجلة.',
    ]),
  ).toMatchObject({ checked: 2, matches: 2, linked: 2 });
  expect(pdfAudit(['(see Ramos (2020) for details)', 'References', author]).matches).toBe(0);
});
