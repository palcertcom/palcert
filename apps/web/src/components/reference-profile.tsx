import {
  referenceStyles,
  organizationReferenceCode,
  referenceProfile,
  profileLabel,
  type ReferenceProfile,
} from '@palcert/contracts/standards/reference-profile';
import type { Locale } from '@/i18n/locales';

export function profileCode(code: string, profile: ReferenceProfile | null) {
  const base = code.trim().toUpperCase();
  if (
    !base ||
    !profile ||
    base.startsWith('ACAD1.') ||
    base.startsWith('REF1.') ||
    referenceProfile(base)
  )
    return base;
  return 'REF1.' + profile.language + '.' + profile.style + '.' + base;
}

export function ProfileFields({
  organizationId,
  code,
  profile,
  change,
  locale,
}: {
  organizationId?: string;
  code: string;
  profile: ReferenceProfile | null;
  change: (value: ReferenceProfile | null) => void;
  locale: Locale;
}) {
  const ar = locale === 'ar';
  const base = code.trim().toUpperCase();
  const finalCode = profileCode(base, profile);
  const readOnly = referenceProfile(base) || base.startsWith('ACAD1.') || base.startsWith('REF1.');
  return (
    <fieldset className="pc-field">
      <legend>{ar ? 'لغة الرسالة ونمط التوثيق' : 'Thesis language and citation style'}</legend>
      {readOnly ? (
        <p>
          {organizationId && !organizationReferenceCode(base, organizationId)
            ? ar
              ? 'هذا الرمز لا يستورد إعدادات مؤسسة أخرى. ستطبّق قواعد الإصدار الخاص بمؤسستك.'
              : 'This code does not import another institution’s settings. Only the rules of your own version apply.'
            : profileLabel(base, locale) || base}
        </p>
      ) : (
        <>
          <label>
            {ar ? 'لغة المعيار' : 'Standard language'}
            <select
              value={profile?.language ?? ''}
              onChange={(event) => {
                const language = event.target.value;
                change(
                  language === 'AR' || language === 'EN'
                    ? { language, style: profile?.style ?? 'OTHER' }
                    : null,
                );
              }}
            >
              <option value="">{ar ? 'معيار عام' : 'General standard'}</option>
              <option value="AR">{ar ? 'العربية' : 'Arabic'}</option>
              <option value="EN">{ar ? 'الإنجليزية' : 'English'}</option>
            </select>
          </label>
          {profile && (
            <label>
              {ar ? 'نمط التوثيق' : 'Citation style'}
              <select
                value={profile.style}
                onChange={(event) =>
                  change({ ...profile, style: event.target.value as ReferenceProfile['style'] })
                }
              >
                {Object.entries(referenceStyles).map(([key, names]) => (
                  <option key={key} value={key}>
                    {names[ar ? 1 : 0]}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {profile && !readOnly && (
        <p>
          {ar ? 'الرمز النهائي' : 'Final code'} <bdi>{finalCode}</bdi>
        </p>
      )}
      {(profile || readOnly) && (
        <small>
          {ar
            ? 'تظهر هذه المتطلبات للطالب. حدّد اسم الدليل الخاص في اسم المعيار، ثم أضف قواعد القياس للإصدار. لا يثبت اختيار النمط صحة المراجع.'
            : 'Students see these requirements. Name any custom guide in the standard title and add measurable rules to the version. Selecting a style alone does not verify references.'}
        </small>
      )}
    </fieldset>
  );
}

// Draft identities only. Publication and the institution's rules stay versioned.
export const pdfPresets = (['AR', 'EN'] as const).flatMap((language) =>
  (Object.keys(referenceStyles) as ReferenceProfile['style'][])
    .filter((style) => style !== 'OTHER')
    .map((style) => {
      const code = 'REF1.' + language + '.' + style + '.PDF';
      return {
        code,
        nameEn: 'PDF · ' + profileLabel(code, 'en'),
        nameAr: 'PDF · ' + profileLabel(code, 'ar'),
      };
    }),
);

export function PdfCatalogueFields({
  codes,
  language,
  style,
  select,
  locale,
}: {
  codes: string[];
  language: string;
  style: string;
  select: (language: string, style: string) => void;
  locale: Locale;
}) {
  const ar = locale === 'ar';
  const profiles = codes.map(referenceProfile);
  const styles = new Set(profiles.filter((p) => p?.language === language).map((p) => p?.style));
  return (
    <fieldset className="pc-field">
      <legend>{ar ? 'معيار فحص PDF' : 'PDF check standard'}</legend>
      <label htmlFor="pdf-language">{ar ? 'لغة ملف PDF' : 'PDF language'}</label>
      <select
        id="pdf-language"
        required
        value={language}
        onChange={(e) => select(e.target.value, '')}
      >
        <option value="">—</option>
        {profiles.some((p) => p?.language === 'AR') && (
          <option value="AR">{ar ? 'العربية' : 'Arabic'}</option>
        )}
        {profiles.some((p) => p?.language === 'EN') && (
          <option value="EN">{ar ? 'الإنجليزية' : 'English'}</option>
        )}
        {profiles.includes(null) && (
          <option value="general">
            {ar ? 'معايير أخرى دون نمط توثيق محدد' : 'Other standards without a citation profile'}
          </option>
        )}
      </select>
      {language !== 'general' && (
        <>
          <label htmlFor="pdf-style">{ar ? 'طريقة التوثيق' : 'Citation style'}</label>
          <select
            id="pdf-style"
            required
            value={style}
            disabled={!language}
            onChange={(e) => select(language, e.target.value)}
          >
            <option value="">—</option>
            {Object.entries(referenceStyles)
              .filter(([key]) => styles.has(key as ReferenceProfile['style']))
              .map(([key, names]) => (
                <option key={key} value={key}>
                  {names[ar ? 1 : 0]}
                </option>
              ))}
          </select>
        </>
      )}
      <small>
        {ar
          ? 'تظهر الخيارات المنشورة لهذا النوع لدى المؤسسة فقط.'
          : 'Only options published for this document type are listed.'}
      </small>
      {style.endsWith('NB') && (
        <small>
          {ar ? 'لا يمكن إثبات ارتباط الحواشي من ملف PDF.' : 'PDF cannot establish note links.'}
        </small>
      )}
    </fieldset>
  );
}
