import { expect, it } from 'vitest';
import { organizationReferenceCode } from '@palcert/contracts/standards/reference-profile';
import { checklist } from '../../formatting-pilot/src/checklist.mjs';
import { standards, owner } from './pdf-policy.fixture.mjs';
import { binding } from './pdf-policy.fixture.mjs';
import {
  referenceCode,
  standardProfile,
  versionKey,
} from '../../formatting-pilot/src/standard-profile.mjs';
import { classifyReport } from './report-classification';
import { checkBinding, checkCode, checkProfile } from './standard-profile';
import { withEdition } from './standard-profile.fixture';
import type { Checklist } from './unified-check';

const all = Object.entries(standards);
const first = withEdition({ code: 'REF1.EN.APA7.PDF.IUG.MASTER.CENG', version: '1.7' });
const title = {
  ruleCode: 'COVER.TITLE.AR',
  titleEn: 'Our own 18 pt title',
  titleAr: 'عنوان 18 نقطة',
  guidanceEn: 'Use 18 pt',
  guidanceAr: 'اعتمد 18 نقطة',
  evaluationMode: 'MANUAL',
  severity: 'INFO',
  blocking: false,
  outcome: 'INDETERMINATE',
};
function scan(account: typeof first) {
  return {
    binding: versionKey(account),
    layout: { lang: 'en', stats: {}, findings: [], review: [] },
    digital: { 'COVER.TITLE.AR': { state: 'pass' } },
    references: {
      style: 'APA7',
      review: [{ code: 'SOURCE', title: 'Foreign', fix: 'Other rule' }],
    },
  };
}
it('binds all 72 published standards to the issuer and their exact IDs', () => {
  expect(all).toHaveLength(72);
  expect(new Set(all.map(([, code]) => code)).size).toBe(72);
  const count = { math: 0, AR: 0, EN: 0 };
  for (const [standardId, code] of all) {
    const account = {
      organizationId: owner,
      standardId,
      code,
      version: '1.7',
      standardVersionId: 'version-' + standardId,
      pdfPolicy: binding(code, 'version-' + standardId),
    };
    const profile = standardProfile(account);
    expect(profile).not.toBeNull();
    expect(organizationReferenceCode(code, owner)).toBe(code);
    expect(organizationReferenceCode(code, 'unrelated')).toBe('');
    const lang = profile?.language;
    if (profile?.kind === 'math') count.math++;
    else if (lang === 'AR') count.AR++;
    else if (lang === 'EN') count.EN++;
    for (const change of [
      { organizationId: 'journal' },
      { standardId: 'other' },
      { standardVersionId: '' },
      { version: '1.8' },
      { code: code + '.COPY' },
    ]) {
      const other = { ...account, ...change };
      expect(standardProfile(other)).toBeNull();
      expect(referenceCode(other)).toBe('');
      const report = checklist({ ...other, rules: [title] }, scan(account), 'en');
      expect(report.source).toBeUndefined();
      expect(report.external).toEqual([]);
      expect(report.items).toMatchObject([{ title: title.titleEn, state: 'review' }]);
    }
  }
  expect(count).toEqual({ math: 2, AR: 40, EN: 30 });
});
it.each(['ar', 'en'] as const)(
  'does not borrow measurements, remedies or reviews by code in %s',
  (locale) => {
    const account = {
      ...first,
      organizationId: 'journal',
      rules: [
        title,
        { ...title, ruleCode: 'FRONT.RESERVED' },
        { ...title, ruleCode: 'PRINT.MEDIA' },
      ],
    };
    const foreignScan = scan(account);
    const result = classifyReport(checklist(account, foreignScan, locale) as Checklist, locale);
    expect(result.items).toHaveLength(3);
    for (const item of result.items) {
      expect(item.state).toBe('fail');
      expect(item.note).toContain(locale === 'ar' ? title.guidanceAr : title.guidanceEn);
      expect(item.note).not.toMatch(/Foreign|third thumbnail|الصفحة الثالثة|16 pt/);
    }
    expect(result.passed).toBe(false);
  },
);
it('drops evidence after a version change, even under a reused label', () => {
  const report = (version: string) =>
    checklist({ ...first, standardVersionId: version, rules: [title] }, scan(first), 'en');
  expect(report(first.standardVersionId).items[0]?.state).toBe('pass');
  expect(report('different').items[0]?.state).toBe('review');
  expect(
    checklist({ code: first.code, version: first.version, rules: [title] }, scan(first)).source,
  ).toBeUndefined();
});
it('isolates duplicate university and journal rules and preserves server outcomes', () => {
  for (const organizationId of ['europe', 'journal']) {
    const data = {
      ...first,
      organizationId,
      standardCode: first.code,
      standardVersionLabel: first.version,
    };
    expect(checkCode(data)).toBe('');
    expect(checkProfile(data)).toBeNull();
    expect(checkBinding(data)).not.toBe(versionKey(first));
    const rules = [
      {
        ...title,
        ruleCode: 'PDF.INSET.LEFT',
        evaluationMode: 'DETERMINISTIC',
        outcome: organizationId === 'journal' ? 'FAIL' : 'PASS',
      },
    ];
    const r = checklist({ ...data, rules }, scan(data), 'en');
    expect(r.items).toHaveLength(1);
    expect(r.passed).toBe(organizationId === 'europe');
    expect(r.items[0]?.title).toBe(title.titleEn);
  }
});
