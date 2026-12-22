import {
  referenceStyles,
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
  code,
  profile,
  change,
  locale,
}: {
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
        <p>{profileLabel(base, locale) || base}</p>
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
