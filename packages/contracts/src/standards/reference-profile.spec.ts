import { describe, expect, it } from 'vitest';
import { profileLabel, referenceProfile, referenceStyles } from './reference-profile.js';
import { isValidStandardCode } from './standard.js';
describe('standard language and bibliography identity', () => {
  it.each(Object.keys(referenceStyles))('round-trips %s in both languages', (style) => {
    for (const language of ['AR', 'EN']) {
      const code = 'REF1.' + language + '.' + style + '.PHD.HISTORY';
      expect(isValidStandardCode(code)).toBe(true);
      expect(referenceProfile(code)).toEqual({ language, style });
    }
  });
  it('keeps the two Chicago systems distinct and localizes the selection', () => {
    expect(profileLabel('REF1.EN.CHICAGO18AD.PHD', 'ar')).toContain('المؤلف والسنة');
    expect(profileLabel('REF1.AR.CHICAGO18NB.PHD', 'en')).toContain('Arabic · Chicago 18 · Notes');
    expect(profileLabel('IUG.PHD.EN.WORD.CE', 'en')).toBe('English · APA 7');
    expect(profileLabel('CUSTOM.PHD', 'en')).toBe('');
  });
  it.each([
    'REF1.EN.APA7',
    'REF1.DE.APA7.MA',
    'REF1.AR.UNKNOWN.PHD',
    'REF1.AR.APA7.',
    'REF1.EN.APA7.' + 'A'.repeat(100),
  ])('rejects invalid identity %s', (code) => expect(isValidStandardCode(code)).toBe(false));
});
