import { expect, it } from 'vitest';
import { captionSide, guideChecks, guidePage, spacing } from '../../formatting-pilot/src/guide.mjs';
import { measuredChecklist as checklist } from './standard-profile.fixture';
import { classifyReport } from './report-classification';
import type { Checklist } from './unified-check';

const code = 'REF1.EN.APA7.PDF.IUG.MASTER.CENG';
const pages = (approval = true) =>
  [
    {},
    { declaration: true },
    { approval },
    { abstract: 'EN' },
    { abstract: 'AR' },
    { dedication: true },
    { thanks: true },
    { index: true },
  ].map((data, i) => ({
    page: i + 1,
    index: i === 7,
    digital: { ...data, guide: { index: i === 7 ? 1 : 0, evidence: true } },
  }));
const stats = { start: 9, end: 10 };
const account = {
  code,
  version: '1.7',
  rules: [
    'FRONT.RESERVED',
    'FRONT.DECLARATION',
    'FRONT.DECISION',
    'BODY.LEADING',
    'BODY.PROOF',
  ].map((ruleCode) => ({
    ruleCode,
    titleAr: ruleCode,
    titleEn: ruleCode,
    evaluationMode: 'MANUAL',
    severity: 'INFO',
    outcome: 'INDETERMINATE',
    guidanceAr: 'راجع المصدر',
    guidanceEn: 'Review the source',
  })),
};
it.each(['ar', 'en'] as const)(
  'uses stage-specific evidence without scoring external proof in %s',
  (locale) => {
    const report = (mathStage: string, approval: boolean) => {
      const scan = {
        guide: guideChecks(pages(approval), stats, code),
        layout: {
          lang: 'en',
          stats: { thirdPage: approval ? 'marked' : 'blank' },
          review: [],
          findings: [],
        },
        digital: { 'FRONT.DECISION': { state: 'na' } },
      };
      return classifyReport(
        checklist({ ...account, mathStage }, scan, locale) as Checklist,
        locale,
      );
    };
    const final = report('final', true);
    expect(final.items.map((x) => x.id)).not.toContain('FRONT.RESERVED');
    expect(final.items.map((x) => x.id)).not.toContain('BODY.PROOF');
    expect(final.external).toContain(locale === 'ar' ? 'راجع المصدر' : 'Review the source');
    const state = (r: Checklist, id: string) => r.items.find((x) => x.id === id)?.state;
    expect(state(final, 'FRONT.DECISION')).toBe('pass');
    expect(state(final, 'BODY.LEADING')).toBe('fail');
    expect(state(report('final', false), 'FRONT.DECISION')).toBe('fail');
    expect(state(report('pre-defence', false), 'FRONT.RESERVED')).toBe('pass');
    expect(state(report('pre-defence', true), 'FRONT.RESERVED')).toBe('fail');
  },
);
it('detects a continued dedication, empty approval and an out-of-order abstract', () => {
  const sample = pages();
  sample[2]!.digital.guide.evidence = false;
  sample.splice(6, 0, { page: 7, index: false, digital: { guide: { index: 0, evidence: true } } });
  [sample[3], sample[4]] = [sample[4]!, sample[3]!];
  const r = guideChecks(
    sample.map((p, i) => ({ ...p, page: i + 1 })),
    { start: 10, end: 11 },
    code,
  );
  expect(r).toMatchObject({
    common: { 'FRONT.DEDICATION': { state: 'review' }, 'ABSTRACT.ORDER': { state: 'fail' } },
    final: { 'FRONT.DECISION': { state: 'review' } },
  });
});
it.each(['AR', 'EN'])('separates line and paragraph gaps in %s', (lang) => {
  const test = (delta: number, gap: number) =>
    spacing(
      [
        {
          page: 9,
          digital: {
            prose: [0, delta, 2 * delta, 3 * delta + gap].map((y, line) => ({
              y,
              line,
              lang,
              size: lang === 'AR' ? 14 : 12,
              x: line === 3 ? 128 : 100,
              right: line === 3 ? 372 : 400,
            })),
          },
        },
      ],
      lang,
    );
  expect(test(20, 6)).toMatchObject({
    'BODY.LEADING': { state: 'pass' },
    'BODY.PARAGRAPH': { state: 'pass' },
  });
  expect(test(20, 0)).toMatchObject({ 'BODY.PARAGRAPH': { state: 'fail', pages: [9] } });
  expect(test(14, 6)).toMatchObject({ 'BODY.LEADING': { state: 'fail' } });
});
it('requires a table below or a figure above the caption and rejects ambiguous evidence', () => {
  const page = { guide: { table: [130, 145], ink: [40, 60] } };
  for (const type of ['table', 'figure']) {
    expect(captionSide({ type, y: 100 }, page)).toBe(true);
    expect(captionSide({ type, y: type === 'table' ? 175 : 20 }, page)).toBe(false);
    expect(captionSide({ type, y: 400 }, page)).toBeNull();
  }
});
it('distinguishes a programme header, complete degree statement and supervisor from bare labels', () => {
  const cover = (name: string, degree: string, supervisor: string) =>
    guidePage(
      [name, supervisor, degree].map((text, i) => ({
        text,
        y: 80 + i * 300,
        size: 12,
        family: 'EN',
        bold: true,
      })),
      { page: 1 },
      842,
      code,
    );
  const statement =
    'A thesis submitted in partial fulfilment of the requirements for the degree of Master of Computer Engineering';
  expect(cover('Computer Engineering', statement, 'Supervised by Sample Name')).toMatchObject({
    degree: true,
    program: true,
    supervisor: true,
  });
  expect(cover('Physics', 'Master', 'Supervisor')).toMatchObject({
    degree: false,
    program: false,
    supervisor: false,
  });
});
it('matches readable APA citations only to the same author and year', () => {
  const check = (year: string) =>
    guideChecks(
      [9, 10].map((page) => ({
        page,
        digital: {
          guide: guidePage(
            [
              {
                text:
                  page === 9 ? 'Research (Wilson, 2021).' : 'Wilson, J. (' + year + '). Research.',
              },
            ],
            { page },
            842,
            code,
          ),
          prose: [],
          referenceTitle: page === 10,
          captions: [],
        },
      })),
      { start: 9, end: 11 },
      code,
    );
  expect(check('2021')).toMatchObject({ common: { 'APA.PAIR': { state: 'pass' } } });
  expect(check('2022')).toMatchObject({ common: { 'APA.CITE': { state: 'review', pages: [9] } } });
});
