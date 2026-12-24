// Optional immutable classification, portable with the existing standard code.
// It declares requirements. Only measured rules may affect a determination.
export const referenceStyles = {
  APA7: ['APA 7', 'APA 7', 'APA_7'],
  APA6: ['APA 6', 'APA 6', 'APA_6'],
  CHICAGO18AD: ['Chicago 18 · Author–date', 'شيكاغو 18 · المؤلف والسنة', 'CHICAGO'],
  CHICAGO18NB: [
    'Chicago 18 · Notes and bibliography',
    'شيكاغو 18 · الحواشي وقائمة المراجع',
    'CHICAGO',
  ],
  CHICAGO17AD: ['Chicago 17 · Author–date', 'شيكاغو 17 · المؤلف والسنة', 'CHICAGO'],
  CHICAGO17NB: [
    'Chicago 17 · Notes and bibliography',
    'شيكاغو 17 · الحواشي وقائمة المراجع',
    'CHICAGO',
  ],
  IEEE: ['IEEE', 'IEEE', 'IEEE'],
  MLA: ['MLA', 'MLA', 'MLA'],
  OTHER: ['Institution guide', 'دليل المؤسسة', ''],
} as const;
export type ReferenceStyle = keyof typeof referenceStyles;
export type ReferenceProfile = { language: 'AR' | 'EN'; style: ReferenceStyle };

export function referenceProfile(code: string): ReferenceProfile | null {
  if (code === 'IUG.PHD.EN.WORD.CE') return { language: 'EN', style: 'APA7' };
  const parts = /^REF1\.(AR|EN)\.([A-Z0-9]+)\.[A-Z0-9]/.exec(code);
  if (!parts || !Object.hasOwn(referenceStyles, parts[2]!)) return null;
  return { language: parts[1] as 'AR' | 'EN', style: parts[2] as ReferenceStyle };
}
export function profileLabel(code: string, locale: string) {
  const profile = referenceProfile(code);
  const lang = profile?.language ?? /^ACAD1\.[A-Z0-9]+\.(AR|EN)\./.exec(code)?.[1];
  if (!lang) return '';
  const ar = locale === 'ar';
  const name = lang === 'AR' ? (ar ? 'العربية' : 'Arabic') : ar ? 'الإنجليزية' : 'English';
  return profile ? name + ' · ' + referenceStyles[profile.style][ar ? 1 : 0] : name;
}
