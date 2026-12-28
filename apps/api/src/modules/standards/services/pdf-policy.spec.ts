import { validatePdfPolicy, policyReference } from './pdf-policy';
const sample = {
  kind: 'custom',
  language: 'EN',
  degree: 'MASTER',
  style: 'APA7',
  params: { lineMin: 1, lineMax: 2, body: 12, startAt: 1, issuer: 'Journal' },
  rules: { 'NUMBER.START': { enabled: true, titleEn: 'Start' } },
};
const templates = { EN: sample };
describe('PDF policy input', () => {
  it('uses only the authorized schema, never the submitted code', () => {
    expect(() => validatePdfPolicy(sample, templates)).not.toThrow();
    expect(policyReference(sample, 'CUSTOM')).toBe('REF1.EN.APA7.PDF');
    expect(policyReference(undefined, 'CUSTOM')).toBe('CUSTOM');
  });
  it.each([
    { language: 'missing' },
    { organizationId: 'another' },
    { params: { ...sample.params, lineMin: 4 } },
    { params: { ...sample.params, startAt: 1.5 } },
    { params: { ...sample.params, body: Infinity } },
    { rules: { 'NUMBER.START': { enabled: 'yes', titleEn: 'X' } } },
    { rules: { 'NUMBER.EXTRA': { enabled: false, titleEn: 'X' } } },
  ])('rejects foreign or malformed rules %p', (edit) => {
    expect(() => validatePdfPolicy({ ...sample, ...edit }, templates)).toThrow();
  });
});
