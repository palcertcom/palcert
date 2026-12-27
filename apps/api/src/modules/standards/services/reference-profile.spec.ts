import { RULE_SCHEMA_VERSION } from '@palcert/contracts';
import { validateRuleSet } from './standard-version.service';
import type { StandardRuleRow } from './rule-mapping';
const styleRule = (text: string): StandardRuleRow => ({
  id: 'test',
  ruleCode: 'CITATION.WORD.STYLE',
  category: 'CITATIONS',
  evaluationMode: 'DETERMINISTIC',
  scope: { kind: 'DOCUMENT', property: 'declaredBibliographyStyle' },
  operator: 'EQUALS',
  expectedValue: { type: 'STRING', text },
  unit: null,
  tolerance: null,
  severity: 'MINOR',
  blocking: false,
  autofix: 'NONE',
  origin: 'ORGANIZATION_POLICY',
  originReference: null,
  titleEn: 'Style',
  titleAr: 'النمط',
  descriptionEn: null,
  descriptionAr: null,
  guidanceEn: null,
  guidanceAr: null,
  displayOrder: 1,
  ruleSchemaVersion: RULE_SCHEMA_VERSION,
});
describe('citation profile validation', () => {
  it('guards publication against contradictory measures', () => {
    expect(validateRuleSet([styleRule('CHICAGO')], 'REF1.EN.APA7.PHD').issues).toEqual([
      expect.objectContaining({ code: 'CITATION_PROFILE_CONFLICT' }),
    ]);
    expect(validateRuleSet([styleRule('APA_6')], 'IUG.PHD.EN.WORD.CE').valid).toBe(false);
  });
  it('checks only the measurable Word family and keeps legacy standards compatible', () => {
    for (const style of ['CHICAGO18NB', 'CHICAGO18AD']) {
      expect(validateRuleSet([styleRule('CHICAGO')], 'REF1.AR.' + style + '.PHD').issues).toEqual(
        [],
      );
    }
    expect(validateRuleSet([styleRule('APA_7')], 'IUG.PHD.EN.WORD.CE').valid).toBe(true);
    expect(validateRuleSet([styleRule('APA_6')], 'LEGACY').valid).toBe(true);
  });
});

it('validates the issuing organization without imposing a copied institutional code on other publishers', () => {
  const code = 'REF1.EN.APA7.PDF.IUG.MASTER.CENG';
  const rules = [styleRule('CHICAGO')];
  expect(validateRuleSet(rules, code, '10a057e9-a5c6-41fa-adb7-fb2aca28e514').valid).toBe(false);
  expect(validateRuleSet(rules, code, 'different-owner').valid).toBe(true);
  expect(validateRuleSet(rules, 'REF1.EN.APA7.PDF.CENG', 'different-owner').valid).toBe(false);
});
