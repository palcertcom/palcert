import { standardProfile } from '../../formatting-pilot/src/standard-profile.mjs';
import { pageAudit as measurePages } from '../../formatting-pilot/src/edition-audit.mjs';
import { expect, it } from 'vitest';
import { pageAudit, referenceTypography } from './pdf-policy.fixture.mjs';
import { sectionEvidence } from '../../formatting-pilot/src/edition-audit.mjs';
import { owner, standards } from './pdf-policy.fixture.mjs';
import { binding } from './pdf-policy.fixture.mjs';
import { checklist } from '../../formatting-pilot/src/checklist.mjs';
import { versionKey } from '../../formatting-pilot/src/standard-profile.mjs';

const page = (page: number, letter: string, heading: string, more: string[] = []) => ({
  page,
  letter,
  blank: page === 3,
  digital: {
    edition: sectionEvidence(
      [heading, ...more].map((text) => ({ text })),
      [{ str: heading }],
      { page, letter },
    ),
  },
});
const pages = (ar = false) => [
  page(1, '', 'Cover'),
  page(2, '', 'Declaration'),
  page(3, '', ''),
  page(4, ar ? 'أ' : 'I', 'Abstract'),
  page(5, ar ? 'ب' : 'II', 'Translation'),
  page(6, ar ? 'ت' : 'III', 'List of Tables', ['Table 1.1 .... 4']),
  page(7, '1', ar ? 'الفصل الأول' : 'Chapter One'),
  page(8, '2', 'Body'),
];
it.each(['AR', 'EN'])(
  'checks preliminary labels, first chapter and sequence separately in %s',
  (lang) => {
    const p = pages(lang === 'AR');
    expect(pageAudit(p, lang)).toMatchObject({
      'NUMBER.FRONT': { state: 'pass' },
      'NUMBER.START': { state: 'pass', pages: [7] },
      'NUMBER.BODY': { state: 'pass' },
      'LISTS.TABLE.PAGE': { state: 'pass' },
      'NUMBER.WESTERN': { state: 'pass' },
    });
    p[4]!.letter = '1';
    p[6]!.letter = '2';
    p[7]!.letter = '4';
    expect(pageAudit(p, lang)).toMatchObject({
      'NUMBER.FRONT': { state: 'fail', pages: [5] },
      'NUMBER.START': { state: 'fail', pages: [5, 7] },
      'NUMBER.BODY': { state: 'fail', pages: [7, 8] },
    });
  },
);
it('keeps the chapter divider out of the numbering and checks both digit sets before normalization', () => {
  const p = pages(true);
  p[6] = page(7, '', 'الفصل الأول');
  p[7] = page(8, '1', 'المقدمة');
  p[0] = page(1, '', 'تاريخ ٢٠٢٦');
  p[1] = page(2, '', 'رقم ۵');
  expect(pageAudit(p, 'AR')).toMatchObject({
    'NUMBER.START': { state: 'pass', pages: [8] },
    'NUMBER.WESTERN': { state: 'fail', pages: [1, 2] },
  });
});
it('rejects a shared list page, but ignores a dotted entry in the contents', () => {
  const p = pages();
  p[5] = page(6, 'III', 'Contents', ['List of Tables .... III']);
  expect(pageAudit(p, 'EN')).not.toHaveProperty(['LISTS.TABLE.PAGE']);
  p[5] = page(6, 'III', 'فهرس الجداول', ['جدول 1.1 ..... 1', 'فهرس الأشكال']);
  expect(pageAudit(p, 'EN')).toMatchObject({ 'LISTS.TABLE.PAGE': { state: 'fail', pages: [6] } });
  p[5] = page(6, 'III', 'Acknowledgements', ['List of Tables', 'Table 1 ... 2']);
  expect(pageAudit(p, 'EN')).toMatchObject({ 'LISTS.TABLE.PAGE': { state: 'fail' } });
});
const line = (...runs: [string, boolean?][]) => ({
  text: runs.map((r) => r[0]).join(' '),
  parts: runs.map(([s, italic]) => ({ s, italic })),
});
function refs(...lines: ReturnType<typeof line>[]) {
  const r = referenceTypography();
  r.page([line(['References']), ...lines], { page: 9 });
  return r.finish();
}
it('isolates typography from the volume, issue, publisher and description', () => {
  const r = refs(
    line(['Name (2020).', false], ['Book title', true], ['. Example Press.', false]),
    line(
      ['مؤلف (2022).', false],
      ['عنوان الرسالة', true],
      ['[رسالة ماجستير غير منشورة]. جامعة الاختبار.', false],
    ),
    line(['Name (2023). Article.', false], ['A Journal', true], [', 23(4), 1–6.', false]),
  );
  expect(r).toMatchObject({
    'APA.BOOK.TITLE': { state: 'pass' },
    'APA.THESIS.TITLE': { state: 'pass' },
    'APA.THESIS.BRACKETS': { state: 'pass' },
    'APA.JOURNAL.NAME': { state: 'pass' },
    'APA.JOURNAL.VOLUME': { state: 'fail', pages: [9] },
  });
  expect(JSON.stringify(r)).not.toContain('Name');
});
it('does not infer unpublished status or invent a font when the evidence is missing', () => {
  const r = refs(
    line(['Name (2020). A book. Example Press.']),
    line(['Name (2021). Title (Unpublished doctoral dissertation). University.', false]),
    line(
      ['Name (2022).', false],
      ['Title', true],
      ['[Doctoral dissertation, Example University]. Archive.', false],
    ),
  );
  expect(r).toMatchObject({
    'APA.BOOK.TITLE': { state: 'review' },
    'APA.THESIS.TITLE': { state: 'fail' },
    'APA.THESIS.BRACKETS': { state: 'fail', count: 2 },
  });
  expect(
    refs(
      line(
        ['Author (2021).', false],
        ['Title', true],
        ['[Doctoral dissertation, Example University]. Archive.', false],
      ),
    ),
  ).toMatchObject({ 'APA.THESIS.BRACKETS': { state: 'pass' } });
});
it('uses only the verified 1.7 guide, selected style and matching tenant on all 72 profiles', () => {
  let applied = 0,
    apa = 0;
  for (const [standardId, code] of Object.entries(standards)) {
    const account = {
      standardId,
      organizationId: owner,
      standardVersionId: 'test-v',
      pdfPolicy: binding(code, 'test-v'),
      code,
      version: '1.7',
      rules: [
        {
          ruleCode: 'NUMBER.FRONT',
          titleAr: 'test',
          severity: 'INFO',
          evaluationMode: 'MANUAL',
          outcome: 'INDETERMINATE',
        },
      ],
    };
    const lang = code.split('.')[1]!.toLowerCase();
    const scan = {
      binding: versionKey(account),
      layout: { lang, stats: {}, findings: [], review: [] },
      edition: {
        ...pageAudit(pages(lang === 'ar'), lang.toUpperCase()),
        ...refs(line(['Name (2020). Title. Example Press.', false])),
      },
    };
    const ids = (a: typeof account) =>
      checklist(a, { ...scan, binding: versionKey(a) }, 'ar').items.map(
        (r: { id: string }) => r.id,
      );
    const active = ids(account);
    if (active.includes('NUMBER.WESTERN')) applied++;
    if (active.includes('APA.BOOK.TITLE')) apa++;
    for (const other of [
      { ...account, organizationId: 'another' },
      { ...account, version: '1.6' },
    ]) {
      expect(ids(other)).not.toContain('NUMBER.WESTERN');
      expect(ids(other)).not.toContain('APA.BOOK.TITLE');
    }
  }
  expect([applied, apa]).toEqual([70, 55]);
});
it('handles table-list continuation and checks the last page before another heading', () => {
  const p = pages();
  p.splice(6, 2, page(7, 'IV', 'Table 1.2 .... 5'), page(8, '1', 'Introduction'));
  expect(pageAudit(p, 'EN')).toMatchObject({ 'LISTS.TABLE.PAGE': { state: 'pass' } });
  p[6] = page(7, 'IV', 'Table 1.2 .... 5', ['List of Figures']);
  expect(pageAudit(p, 'EN')).toMatchObject({ 'LISTS.TABLE.PAGE': { state: 'fail', pages: [7] } });
});
it('checks a multi-line reference without exposing titles or assuming all entries are books', () => {
  const a = referenceTypography();
  a.page([line(['References']), line(['Doe (2020).', false], ['Part one', true])], { page: 10 });
  a.page(
    [
      line(['part two. Example Press.', false]),
      line(['Smith (2019). Web page. https://example.org', false]),
      line(['Appendices']),
      line(['Smith (2020). Book. Test Press.', false]),
    ],
    { page: 11 },
  );
  expect(a.finish()).toEqual({ 'APA.BOOK.TITLE': { state: 'fail', pages: [10, 11], count: 1 } });
});
it('avoids treating an unrecognized start or an image as proof of compliance', () => {
  const p = pages();
  p[6] = page(7, '1', 'Unrelated heading');
  p[4] = page(5, 'II', '');
  expect(pageAudit(p, 'EN')).toMatchObject({
    'NUMBER.START': { state: 'review' },
    'NUMBER.WESTERN': { state: 'review', pages: [5] },
  });
});
it('preserves a server failure and places the start beside the front-matter rule without dangling separators', () => {
  const [standardId, code] = Object.entries(standards).find(([, code]) =>
    code.startsWith('REF1.EN.APA7.'),
  )!;
  const account = {
    organizationId: owner,
    standardId,
    code,
    standardVersionId: 'qa',
    pdfPolicy: binding(code, 'qa'),
    version: '1.7',
    rules: [
      {
        ruleCode: 'NUMBER.FRONT',
        titleEn: 'Front',
        severity: 'INFO',
        evaluationMode: 'MANUAL',
        outcome: 'INDETERMINATE',
      },
      {
        ruleCode: 'NUMBER.BODY',
        titleEn: 'Sequence',
        severity: 'MAJOR',
        blocking: true,
        evaluationMode: 'DETERMINISTIC',
        outcome: 'FAIL',
      },
    ],
  };
  const report = checklist(
    account,
    {
      binding: versionKey(account),
      layout: { lang: 'en', findings: [], review: [], stats: {} },
      edition: pageAudit(pages(), 'EN'),
    },
    'en',
  );
  expect(report.items.slice(0, 3)).toMatchObject([
    { id: 'NUMBER.FRONT', state: 'pass' },
    { id: 'NUMBER.START', state: 'pass' },
    { id: 'NUMBER.BODY', state: 'fail' },
  ]);
  for (const row of report.items) expect(row.note).not.toMatch(/•$/u);
});

it('uses independent settings and rule switches even when two tenants choose the same code', () => {
  const code = 'REF1.EN.APA7.PDF.IUG.MASTER.CENG';
  const original = binding(code, 'v1')!;
  const custom: typeof original = {
    ...binding(code, 'v2')!,
    organizationId: 'journal',
    standardId: 'article',
    version: '2027',
  };
  custom.spec.kind = 'custom';
  custom.spec.params.startAt = 5;
  custom.spec.rules['NUMBER.WESTERN'].enabled = false;
  custom.spec.rules['NUMBER.START'].customText = true;
  custom.spec.rules['NUMBER.START'].titleEn = 'Begin with five';
  custom.spec.rules['NUMBER.START'].fixEn = 'Start the first chapter at 5.';
  const report = (pdfPolicy: typeof original) => {
    const a = {
      ...pdfPolicy,
      pdfPolicy,
      rules: [{ ruleCode: 'PAGE.WIDTH', outcome: 'PASS', blocking: true }],
    };
    const p = standardProfile(a)!;
    return checklist(
      a,
      {
        binding: versionKey(a),
        layout: { lang: 'en', stats: {} },
        edition: measurePages(pages(), 'EN', p.settings),
      },
      'en',
    ).items;
  };
  expect(report(original)).toContainEqual(
    expect.objectContaining({ id: 'NUMBER.START', state: 'pass' }),
  );
  const items = report(custom);
  expect(items).toContainEqual(
    expect.objectContaining({
      id: 'NUMBER.START',
      state: 'fail',
      title: 'Begin with five',
      note: expect.stringContaining('at 5'),
    }),
  );
  expect(items).not.toContainEqual(expect.objectContaining({ id: 'NUMBER.WESTERN' }));
  expect(standardProfile({ ...original, pdfPolicy: custom })).toBeNull();
  expect(standardProfile(original)).toBeNull();
});
