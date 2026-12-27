import { expect, it } from 'vitest';
import { structuredText, captionParts } from '../../formatting-pilot/src/pdf-structure.mjs';
import { auditReferences } from '../../formatting-pilot/src/reference-audit.mjs';
import { digitalChecks, observePage } from '../../formatting-pilot/src/digital.mjs';
import { measuredChecklist as checklist } from './standard-profile.fixture';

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
  expect(result.totals).toEqual({ pass: 5, fail: 1, review: 1 });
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
  const hidden = checklist(input, { ...scan, tagged: false });
  expect(hidden.items).toEqual([]);
  expect(hidden.passed).toBe(false);
  expect(hidden.summary).toContain('لا توجد بنود');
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
    'MATH.DECISION': { state: 'fail', absent: true },
    'MATH.DECL': { state: 'fail', absent: true },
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
  const visible = checklist({ ...ar, rules }, measurements).items;
  expect(visible).not.toContainEqual(expect.objectContaining({ id: 'CITATION.REGION.PDF' }));
  expect(visible).toContainEqual(
    expect.objectContaining({ id: 'CITATION.TARGET.PDF', state: 'review' }),
  );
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
it('removes examiner checks in both locales even with stale citation data and published guide rows', () => {
  const archived = {
    ...ar,
    verdict: 'pass',
    rules: [
      rule('PAGE.WIDTH', 'PASS'),
      rule('PAGE.MARGINS'),
      rule('APA.CITE'),
      rule('APA.PAIR'),
      rule('APA.ORDER'),
      rule('REF.GAP'),
    ],
  };
  const measures = {
    layout: { ...scan.layout, findings: [] },
    digital: {
      'APA.CITE': { state: 'review' },
      'APA.PAIR': { state: 'fail' },
      'APA.ORDER': { state: 'pass' },
      'REF.GAP': { state: 'pass' },
    },
    references: {
      style: 'APA7',
      review: ['YEAR', 'UNMATCHED', 'UNLINKED', 'AMBIGUOUS', 'NO_CITATIONS', 'SEPARATOR'].map(
        (code) => ({ code }),
      ),
    },
  };
  for (const locale of ['ar', 'en']) {
    const report = checklist(archived, measures, locale);
    expect(report.items.map((x: { id: string }) => x.id)).toEqual([
      'PAGE.WIDTH',
      'PDF.INSET.LEFT',
      'PDF.INSET.RIGHT',
      'PDF.INSET.TOP',
      'PDF.INSET.BOTTOM',
      'APA.ORDER',
      'REF.GAP',
    ]);
    expect(report.passed).toBe(true);
    expect(report.totals).toEqual({ pass: 7, fail: 0, review: 0 });
    expect(checklist({ ...archived, verdict: 'fail' }, measures, locale).passed).toBe(false);
    for (const id of ['REF.GAP', 'APA.ORDER']) {
      expect(
        checklist(
          archived,
          { ...measures, digital: { ...measures.digital, [id]: { state: 'fail' } } },
          locale,
        ).passed,
      ).toBe(false);
    }
  }
});
it('removes the two legacy supplements without hiding a mandatory or unrelated rule', () => {
  const input = {
    code: 'REF1.EN.APA7.PDF.IUG.PHD.ENG',
    version: '1.6',
    rules: [rule('PAGE.WIDTH', 'PASS')],
  };
  const ids = checklist(input, {}).items.map((x: { id: string }) => x.id);
  expect(ids).not.toContain('APA.CITE');
  expect(ids).not.toContain('APA.PAIR');
  expect(ids).toEqual(
    expect.arrayContaining([
      'APA.YEAR',
      'APA.NAMES',
      'APA.ORDER',
      'REF.GAP',
      'APA.DOI',
      'APA.QUOTE',
    ]),
  );
  const required = {
    ...ar,
    rules: [{ ...rule('APA.CITE', 'FAIL'), blocking: true }, rule('APA.PAIR', 'FAIL')],
  };
  expect(checklist(required, { layout: { ...scan.layout, findings: [] } }).totals.fail).toBe(2);
  expect(checklist({ ...ar, code: 'CUSTOM', rules: [rule('APA.PAIR')] }, {}).totals.review).toBe(1);
});
it('compares compound surnames letter by letter and detects real out-of-order entries', () => {
  const lead = 'de Zee, Q. (2020). Book. Press.',
    next = 'Deb, R. (2021). Paper. Journal.';
  expect(JSON.stringify(pdfAudit(['References', lead, next]))).toContain('ORDER');
  expect(JSON.stringify(pdfAudit(['References', next, lead]))).not.toContain('ORDER');
});

it('still reads Arabic and English reference entries without pairing them to prose', () => {
  const refs = [
    'قائمة المراجع',
    'سالم، أحمد. (2020). عنوان أول. دار النشر.',
    'سالم، محمد. (2020). عنوان آخر. دار النشر.',
  ];
  const a = pdfAudit(['(سالم وآخرون، ٢٠٢٠)', ...refs]);
  expect(a.entries).toBe(2);
  expect(a).toEqual(pdfAudit(['No citations here', ...refs]));
  expect(a.review).toEqual([]);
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

it('keeps both published Chicago programmes on Arabic layout, without importing APA rules', () => {
  for (const suffix of ['HIST', 'RIS']) {
    const code = 'REF1.AR.CHICAGO18NB.PDF.IUG.MASTER.' + suffix;
    const account = { ...ar, code };
    const report = checklist(account, scan);
    expect(report.items).toContainEqual(
      expect.objectContaining({ id: 'FRONT.RESERVED', state: 'pass' }),
    );
    expect(report.items).toContainEqual(
      expect.objectContaining({ id: 'PDF.INSET.RIGHT', state: 'fail' }),
    );
    expect(checklist({ ...account, version: '1.6' }, scan).source).toBeUndefined();
    expect(checklist({ ...account, code: code + '.OTHER' }, scan).source).toBeUndefined();
    const data = digitalChecks([], {}, code, null);
    expect(Object.keys(data).some((k) => k.startsWith('APA.'))).toBe(false);
    expect(data).toMatchObject({ 'CHI.BIB': { state: 'review' } });
  }
});

it('requires declaration at both stages and only defers an absent pre-defence approval', () => {
  for (const degree of ['MASTER', 'PHD']) {
    const code = 'IUG.PDF.' + degree + '.MATH.FRONT';
    const rules = ['MATH.DECL', 'MATH.DECISION', 'MATH.COVER', 'MATH.ABSTRACT'].map((x) => rule(x));
    const cover = {
      page: 1,
      digital: {
        readable: true,
        cover: { university: true, phd: degree === 'PHD', master: degree === 'MASTER' },
      },
    };
    const declaration = { page: 2, digital: { readable: true, declaration: true } };
    const approval = { page: 4, digital: { readable: true, approval: true } };
    const abstract = { page: 5, digital: { readable: true, abstract: 'AR' } };
    const check = (sheets: unknown[], mathStage = 'final', locked = false) =>
      checklist(
        {
          code,
          version: '1.7',
          mathStage,
          rules: rules.map((r) =>
            locked && r.ruleCode === 'MATH.DECISION' ? { ...r, blocking: true } : r,
          ),
        },
        { digital: digitalChecks([cover, ...sheets, abstract], {}, code, null) },
        'en',
      );
    expect(check([declaration, approval]).passed).toBe(true);
    // The broad introductory text heuristic can match prose inside a recognised abstract.
    const english = { page: 6, intro: true, digital: { readable: true, abstract: 'EN' } };
    for (const abstracts of [[{ ...abstract, intro: true }], [english, abstract]]) {
      expect(
        digitalChecks([cover, declaration, approval, ...abstracts], {}, code, null),
      ).toMatchObject({ 'MATH.ABSTRACT': { state: 'pass' } });
    }
    expect(check([declaration]).passed).toBe(false);
    expect(check([declaration], 'unknown').passed).toBe(false);
    const draft = check([declaration], 'pre-defence');
    expect(draft.passed).toBe(true);
    expect(draft.items).not.toContainEqual(expect.objectContaining({ id: 'MATH.DECISION' }));
    expect(draft.summary).not.toContain('N/A');
    const empty = { page: 2, emptySheet: true, digital: { readable: false } };
    expect(check([empty, approval]).items).toContainEqual(
      expect.objectContaining({ id: 'MATH.DECL', state: 'fail' }),
    );
    expect(check([empty, declaration], 'pre-defence').passed).toBe(true);
    expect(check([{ ...empty, emptySheet: false }, approval]).items).toContainEqual(
      expect.objectContaining({ id: 'MATH.DECL', state: 'review' }),
    );
    expect(check([declaration], 'pre-defence', true).passed).toBe(false);
    expect(check([], 'pre-defence').passed).toBe(false);
    expect(check([approval], 'pre-defence').passed).toBe(false);
    expect(check([declaration, approval, approval], 'pre-defence').passed).toBe(false);
    expect(
      check([declaration, { page: 4, digital: { readable: false } }], 'pre-defence').passed,
    ).toBe(false);
    expect(check([declaration, { page: 3, intro: true }, approval]).passed).toBe(false);
  }
});

const notesPdf = (texts: string[], page = 1) =>
  auditReferences(
    {
      format: 'PDF',
      lines: texts.map((text, i) => ({
        text,
        where: 'p. 1',
        page: i === 0 ? page : 1,
        y: i === 0 ? 640 : 170 - i * 12,
        height: i === 0 ? 14 : 10,
      })),
    },
    'CHICAGO18NB',
    true,
  );

it('pairs visible full and short Chicago notes and keeps personal text out of the observations', () => {
  const rows = [
    'Discussion [1] and [2]',
    '1. Jane Wilson, Applied Research (Study Press, 2021), 44.',
    '2. Wilson, Applied Research, 49.',
    'References',
    'Wilson, Jane. Applied Research. Study Press, 2021.',
  ];
  const measured = notesPdf(rows);
  expect(measured).toMatchObject({
    coverage: { chicago: { NOTES: true, FULL: true, SHORT: true, BIB: true, ARTICLE: 'na' } },
  });
  expect(JSON.stringify(measured)).not.toContain('Jane Wilson');
  for (const alt of [
    notesPdf(rows, 2),
    notesPdf([...rows, rows[4]!]),
    notesPdf(rows.map((s) => s.replace('Press, 2021)', 'Press, 2019)'))),
    notesPdf(rows.map((s) => s.replace('Discussion [1]', 'Discussion [3]'))),
    notesPdf(rows.slice(1)),
  ]) {
    expect(alt.review).toContainEqual(expect.objectContaining({ code: 'NOTES' }));
  }
});

it('requires matching journal, volume, year and article pagination for Chicago article evidence', () => {
  const lines = [
    'Details [1]',
    '1. Jane Wilson, “A study,” Journal of History 4, no. 2 (2021): 45.',
    'Bibliography',
    'Wilson, Jane. “A study.” Journal of History 4, no. 2 (2021): 40–51.',
  ];
  expect(notesPdf(lines)).toMatchObject({
    coverage: { chicago: { NOTES: true, ARTICLE: true, SHORT: 'na' } },
  });
  expect(notesPdf(lines.map((s) => s.replace('40–51', '')))).not.toMatchObject({
    coverage: { chicago: { ARTICLE: true } },
  });
});

it('keeps the five-column table, omits inapplicable rows and renumbers only visible outcomes', () => {
  const account = {
    code: 'CUSTOM',
    version: '2.0',
    rules: [
      rule('FIRST', 'NOT_APPLICABLE'),
      rule('PAPER', 'PASS'),
      rule('OPTIONAL', 'NOT_APPLICABLE'),
      { ...rule('REQUIRED', 'FAIL'), blocking: true },
      rule('UNCERTAIN'),
      { ...rule('UNREADABLE', 'NOT_APPLICABLE'), requiresReview: true },
    ],
  };
  for (const lang of ['ar', 'en']) {
    const report = checklist(account, {}, lang);
    expect(report.columns).toHaveLength(5);
    expect(report.items).toMatchObject([
      { id: 'PAPER', serial: 1, state: 'pass' },
      { id: 'REQUIRED', serial: 2, state: 'fail' },
      { id: 'UNCERTAIN', serial: 3, state: 'review' },
      { id: 'UNREADABLE', serial: 4, state: 'review' },
    ]);
    expect(report.totals).toEqual({ pass: 1, fail: 1, review: 2 });
    expect(report.summary).not.toMatch(/لا ينطبق|N\/A|Not applicable/i);
    expect(report.passed).toBe(false);
  }
  expect(account.rules).toHaveLength(6);
});

it('limits new measurements to the active guide and its reference style', () => {
  const input = { ...ar, rules: [rule('PAGE.WIDTH', 'PASS'), rule('BODY.FONT')] };
  const observed = {
    ...scan,
    digital: { 'BODY.FONT': { state: 'na' }, 'APA.YEAR': { state: 'fail' } },
    references: { style: 'CHICAGO18NB', review: [{ code: 'NOTES', title: 'Notes' }] },
  };
  for (const code of [ar.code, 'IUG.PDF.MASTER.MATH.FRONT']) {
    const report = checklist(
      { ...input, code, rules: code === ar.code ? input.rules : input.rules.slice(0, 1) },
      observed,
    );
    expect(report.items).toMatchObject([{ id: 'PAGE.WIDTH', serial: 1, state: 'pass' }]);
    expect(report.passed).toBe(true);
  }
});

it('does not add layout or margin placeholders to a size-only standard', () => {
  const input = {
    ...ar,
    rules: [rule('PAGE.HEIGHT', 'PASS'), rule('PDF.INSET.LEFT', 'NOT_APPLICABLE')],
  };
  expect(checklist(input, scan).items).toMatchObject([{ id: 'PAGE.HEIGHT' }]);
  expect(checklist({ ...ar, rules: input.rules.slice(0, 1) }, {}).items).toMatchObject([
    { id: 'PAGE.HEIGHT' },
  ]);
});

it('keeps a Chicago note-link warning on its own row without duplicating it', () => {
  const input = {
    code: 'REF1.AR.CHICAGO18NB.PDF.IUG.MASTER.HIST',
    version: '1.7',
    rules: [rule('CHI.NOTES')],
  };
  const report = checklist(
    input,
    { references: { style: 'CHICAGO18NB', review: [{ code: 'NOTES' }] } },
    'en',
  );
  expect(report.items).toMatchObject([
    {
      id: 'CHI.NOTES',
      state: 'review',
      note: expect.stringContaining('links could not be confirmed'),
    },
  ]);
  expect(report.passed).toBe(false);
});
