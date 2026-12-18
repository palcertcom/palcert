import { describe, expect, it } from 'vitest';
import { academicIssues, academicPath } from './academic.js';
import type { RuleDefinition } from './rule-schema.js';
const code = 'ACAD1.FORMAT.EN.MASTER';
const min: RuleDefinition = {
  ruleCode: 'AR.MIN',
  category: 'ABSTRACT',
  evaluationMode: 'DETERMINISTIC',
  scope: { kind: 'SECTION', sectionKey: 'THESIS_EN_ABSTRACT_AR', property: 'abstractWordCount' },
  operator: 'GREATER_THAN_OR_EQUAL',
  expected: { type: 'NUMBER', number: 200 },
  unit: 'WORDS',
  tolerance: null,
  severity: 'MAJOR',
  blocking: true,
  autofix: 'NONE',
  origin: 'ORGANIZATION_POLICY',
  originReference: null,
  displayOrder: 1,
  titleEn: 'Arabic abstract',
  titleAr: 'الملخص العربي',
  descriptionEn: null,
  descriptionAr: null,
  guidanceEn: null,
  guidanceAr: null,
};
const max: RuleDefinition = { ...min, ruleCode: 'AR.MAX', operator: 'LESS_THAN_OR_EQUAL' };
describe('Academic publication', () => {
  it('resolves only named ancestors of a scope', () => {
    expect(academicPath(code + '.ENG.CSE')).toEqual([code + '.ENG.CSE', code + '.ENG', code]);
    expect(academicPath(code)).toEqual([code]);
    for (const bad of [
      code + '..CSE',
      code + '.A.B.C',
      code + '.' + 'X'.repeat(61),
      'ACAD1.FORMAT.ES.MASTER',
      'LEGACY',
    ])
      expect(academicPath(bad)).toEqual([]);
  });
  it('accepts a single feasible word count with both inclusive endpoints', () => {
    expect(academicIssues(code, [min, max])).toEqual([]);
    expect(academicIssues(code, [max, min])).toEqual([]);
  });
  it('refuses a reversed interval, duplicate limit or empty integer interval', () => {
    for (const rows of [
      [min, { ...max, expected: { type: 'NUMBER' as const, number: 199 } }],
      [min, { ...min, ruleCode: 'OTHER' }],
      [
        { ...min, operator: 'GREATER_THAN' as const },
        {
          ...max,
          operator: 'LESS_THAN' as const,
          expected: { type: 'NUMBER' as const, number: 201 },
        },
      ],
    ]) {
      expect(academicIssues(code, rows)).toContainEqual(
        expect.objectContaining({ code: 'RULE_CONFLICT' }),
      );
    }
  });
  it('keeps unrelated sections independent and rejects cross-language application', () => {
    const english: RuleDefinition = {
      ...min,
      ruleCode: 'EN.MIN',
      scope: {
        kind: 'SECTION',
        property: 'abstractWordCount',
        sectionKey: 'THESIS_EN_ABSTRACT_EN',
      },
    };
    expect(academicIssues(code, [min, english])).toEqual([]);
    expect(academicIssues('ACAD1.FORMAT.AR.MASTER', [min])[0]?.code).toBe('LANGUAGE_MISMATCH');
  });
  it('leaves ordinary standards alone and blocks indirect or unwritable measurements in this profile', () => {
    for (const rule of [
      { ...min, evaluationMode: 'MANUAL' as const },
      { ...min, autofix: 'SAFE' as const },
      { ...min, scope: { kind: 'DOCUMENT' as const, property: 'unknown' } },
      { ...min, unit: 'PAGES' as const },
    ]) {
      expect(academicIssues('IUG.THESIS.FORMAT', [rule])).toEqual([]);
      expect(academicIssues(code, [rule]).length).toBeGreaterThan(0);
    }
  });
});
