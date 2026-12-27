import { expect, it } from 'vitest';
import { measuredChecklist as checklist } from './standard-profile.fixture';
import { classifyReport } from './report-classification';
import type { Checklist } from './unified-check';

const rule = (ruleCode: string, outcome: string) => ({
  ruleCode,
  outcome,
  titleAr: ruleCode,
  titleEn: ruleCode,
  evaluationMode: 'MANUAL',
  severity: 'INFO',
  guidanceAr: 'راجع موضع الرقم.',
  guidanceEn: 'Check the location.',
});
const account = {
  code: 'REF1.AR.APA7.PDF.IUG.MASTER.CDM',
  version: '1.7',
  rules: [
    rule('PAGE.WIDTH', 'PASS'),
    rule('PAGE.HEIGHT', 'FAIL'),
    rule('NUMBER.PLACE', 'INDETERMINATE'),
    rule('COVER.DATE', 'NOT_APPLICABLE'),
  ],
};
const scan = {
  layout: { lang: 'ar', stats: {}, findings: [], review: [{ code: 'nearFooter', pages: [21] }] },
};
it.each(['ar', 'en'] as const)('accounts for each applicable item once in %s', (locale) => {
  const raw = checklist(account, scan, locale);
  const before = JSON.stringify(raw);
  const result = classifyReport(raw, locale);
  expect(result.items.map(({ state }) => state)).toEqual(['pass', 'fail', 'fail']);
  expect(result.items.slice(0, 2)).toEqual(raw.items.slice(0, 2));
  expect(result.items[2]?.note).toContain('21');
  expect(result.items[2]?.note).toContain(locale === 'ar' ? 'علامات الجدولة' : 'manual spaces');
  expect(result.summary).toBe(
    locale === 'ar' ? 'مطابق 1   •   غير مطابق 2' : 'Passed 1   •   Failed 2',
  );
  expect(result.totals).toEqual({ pass: 1, fail: 2 });
  expect(result.passed).toBe(false);
  expect(JSON.stringify(result.items)).not.toMatch(/تعذّر القياس|Unverified/);
  expect(JSON.stringify(raw)).toBe(before);
  expect(classifyReport(result, locale)).toEqual(result);
});

it('retains final-only approval and keeps unresolved declarations as failures at both stages', () => {
  const math = {
    code: 'IUG.PDF.MASTER.MATH.FRONT',
    version: '1.7',
    rules: [rule('MATH.DECISION', 'INDETERMINATE'), rule('MATH.DECL', 'INDETERMINATE')],
  };
  const measure = {
    digital: { 'MATH.DECISION': { state: 'fail', absent: true }, 'MATH.DECL': { state: 'review' } },
  };
  for (const mathStage of ['final', 'pre-defence']) {
    const data = classifyReport(checklist({ ...math, mathStage }, measure, 'ar'), 'ar');
    expect(data.totals.fail).toBe(mathStage === 'final' ? 2 : 1);
    expect(data.items.find((r) => r.id === 'MATH.DECL')?.note).toContain('استدعاء ملف الإقرار');
  }
});
it('applies the 35-row report policy, retaining the 11 measured failures and all 17 reasons', () => {
  const base: Checklist = checklist(account, scan, 'ar');
  const items: Checklist['items'] = Array.from({ length: 35 }, (_, i) => ({
    serial: i + 1,
    id: i === 34 ? 'AUDIT.NO_LIST' : 'custom.' + i,
    title: 'البند',
    state: i < 7 ? 'pass' : i < 18 ? 'fail' : 'review',
    note: i < 18 ? '' : 'تعذّر القياس • ص ' + i,
  }));
  const report = classifyReport({ ...base, items }, 'ar');
  expect(report.totals).toEqual({ pass: 7, fail: 28 });
  expect(report.items.filter((r) => r.note.startsWith('لم تثبت المطابقة.'))).toHaveLength(17);
  expect(report.items[34]?.note).toContain('ص 34');
  expect(report.items[34]?.note).toContain('فقرة نصية مستقلة');
  expect(report.items[18]?.note).toContain('تضمين الخطوط');
});
it('never promotes an official failure or an empty report, and retains passes', () => {
  for (const verdict of ['pass', 'fail', 'review']) {
    const raw = checklist({ ...account, verdict, rules: [rule('PAGE.WIDTH', 'PASS')] }, {}, 'en');
    expect(classifyReport(raw, 'en').passed).toBe(verdict === 'pass');
    const empty = checklist(
      { ...account, verdict, rules: [rule('PAGE.WIDTH', 'NOT_APPLICABLE')] },
      {},
      'en',
    );
    expect(classifyReport(empty, 'en')).toMatchObject({
      passed: false,
      items: [],
      summary: empty.summary,
    });
  }
});
