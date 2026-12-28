'use client';

import { useState } from 'react';
import { standardsApi, type PdfPolicy, type PdfRule } from '@/lib/api-client';

const labels: Record<string, string> = {
  language: 'لغة المستند',
  kind: 'نوع الفحص',
  degree: 'الدرجة',
  style: 'نظام التوثيق',
  issuer: 'أسماء المؤسسة المقبولة',
  programme: 'أسماء البرنامج المقبولة',
  author: 'حجم اسم المؤلف',
  date: 'حجم التاريخ',
  englishTitle: 'حجم العنوان الإنجليزي',
  arabicTitle: 'حجم العنوان العربي',
  caption: 'حجم تسمية الجدول والشكل',
  equation: 'حجم المعادلة',
  wideMinimum: 'أقل حجم للمعادلة العريضة',
  indentMm: 'مسافة بادئة (مم)',
  hangingMm: 'مسافة معلقة (مم)',
  paragraphGap: 'تباعد الفقرات (نقطة)',
  arabicAbstractMinimum: 'الحد الأدنى لكلمات الملخص العربي',
  declarationPage: 'صفحة الإقرار',
  approvalPage: 'صفحة الحكم',
  reservedPage: 'الصفحة المحجوزة',
  tolerance: 'سماحية حجم الخط',
  body: 'حجم خط المتن',
  chapter: 'حجم عنوان الفصل',
  cellMin: 'أقل حجم في الخلية',
  cellMax: 'أكبر حجم في الخلية',
  spacing: 'تباعد الأسطر',
  marginLeft: 'الهامش الأيسر (مم)',
  marginRight: 'الهامش الأيمن (مم)',
  marginTop: 'الهامش العلوي (مم)',
  marginBottom: 'الهامش السفلي (مم)',
  abstractFirst: 'صفحة الملخص الأول',
  abstractSecond: 'صفحة الملخص الثاني',
  lineMin: 'أدنى نسبة لتباعد الأسطر',
  lineMax: 'أعلى نسبة لتباعد الأسطر',
  heading1: 'حجم العنوان الأول',
  heading2: 'حجم العنوان الثاني',
  refGapMin: 'أقل تباعد للمراجع',
  refGapMax: 'أكبر تباعد للمراجع',
  fontAR: 'الخط العربي',
  fontEN: 'الخط الإنجليزي',
  frontStyle: 'ترقيم التمهيديات',
  frontFrom: 'أول صفحة تمهيدية مرقمة',
  startAt: 'رقم البداية',
  bodyStart: 'بداية المتن',
  digitStyle: 'شكل الأرقام',
  alphabet: 'ترتيب الحروف',
  tableSeparate: 'صفحة مستقلة لفهرس الجداول',
  bookItalic: 'عنوان الكتاب مائل',
  thesisItalic: 'عنوان الرسالة مائل',
  bracketStyle: 'أقواس وصف الرسالة',
  journalItalic: 'اسم المجلة مائل',
  volumeItalic: 'المجلد مائل',
  tableAbove: 'تسمية الجدول أعلاه',
  figureAbove: 'تسمية الشكل أعلاه',
  chapterBold: 'عنوان الفصل عريض',
  headingBold: 'العناوين عريضة',
  coverBold: 'خط الغلاف عريض',
  marginTolerance: 'سماحية الهوامش (مم)',
  chapterOffset: 'إزاحة عنوان الفصل (نقطة)',
  alignmentTolerance: 'سماحية المحاذاة (نقطة)',
  numberAlignment: 'محاذاة رقم الصفحة',
  captionAlignment: 'محاذاة التسميات',
  chapterUnnumbered: 'فاصل الفصل دون رقم',
  footerTolerance: 'سماحية التذييل (مم)',
  tableSequence: 'تسلسل الجداول',
  figureSequence: 'تسلسل الأشكال',
};
const choices: Record<string, string[]> = {
  kind: ['custom', 'math', 'thesis', 'legacy'],
  language: ['AR', 'EN'],
  style: ['APA7', 'CHICAGO18NB', 'OTHER'],
  degree: ['MASTER', 'PHD'],
  frontStyle: ['ARABIC', 'ROMAN', 'roman', 'DECIMAL'],
  digitStyle: ['WESTERN', 'EASTERN', 'PERSIAN'],
  bodyStart: ['CHAPTER_OR_INTRO', 'CHAPTER', 'INTRO'],
  bracketStyle: ['SQUARE', 'ROUND'],
  numberAlignment: ['LEFT', 'RIGHT', 'CENTER'],
  captionAlignment: ['LEFT', 'RIGHT', 'CENTER'],
};
const names: Record<string, string> = {
  custom: 'مخصص',
  math: 'مقدمات الرياضيات',
  thesis: 'رسالة جامعية',
  legacy: 'إصدار سابق',
  AR: 'العربية',
  EN: 'الإنجليزية',
  MASTER: 'ماجستير',
  PHD: 'دكتوراه',
  OTHER: 'دليل المؤسسة',
  CHAPTER_OR_INTRO: 'المقدمة أو الفصل الأول',
  CHAPTER: 'الفصل الأول',
  INTRO: 'المقدمة',
  CENTER: 'وسط',
  LEFT: 'يسار',
  RIGHT: 'يمين',
  ARABIC: 'أ ب ت ث',
  ROMAN: 'I II III',
  roman: 'i ii iii',
  DECIMAL: '1 2 3',
  WESTERN: '0123456789',
  EASTERN: '٠١٢٣٤٥٦٧٨٩',
  PERSIAN: '۰۱۲۳۴۵۶۷۸۹',
  SQUARE: '[ ]',
  ROUND: '( )',
};
type Props = {
  org: string;
  standard: string;
  version: string;
  revision: number;
  ar: boolean;
  editable: boolean;
  busy: boolean;
  mutate: (action: () => Promise<{ etag: string | null }>) => Promise<void>;
};
export function PdfPolicyEditor({
  org,
  standard,
  version,
  revision,
  ar,
  editable,
  busy,
  mutate,
}: Props) {
  const [spec, setSpec] = useState<PdfPolicy | null>(null);
  const [loading, setLoading] = useState(false),
    [error, setError] = useState(false),
    [query, setQuery] = useState('');
  const [templates, setTemplates] = useState<Record<string, PdfPolicy>>({});
  const t = (a: string, b: string) => (ar ? a : b);
  async function open() {
    setLoading(true);
    setError(false);
    try {
      const result = await standardsApi.pdfPolicy(org, standard, version);
      setTemplates(result.templates);
      setSpec(result.spec);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }
  function edit(id: string, r: PdfRule, changes: Partial<PdfRule>) {
    if (spec) setSpec({ ...spec, rules: { ...spec.rules, [id]: { ...r, ...changes } } });
  }
  function field(k: string, value: string | number | boolean, top = false) {
    if (!spec) return null;
    const update = (v: typeof value) =>
      setSpec(top ? { ...spec, [k]: v } : { ...spec, params: { ...spec.params, [k]: v } });
    return (
      <label key={k}>
        {ar
          ? ((top ? labels[k] : k === 'degree' ? 'حجم سطر الدرجة' : labels[k]) ?? k)
          : !top && k === 'degree'
            ? 'Degree size'
            : k.replace(/([A-Z])/g, ' $1')}
        {typeof value === 'boolean' ? (
          <input type="checkbox" checked={value} onChange={(e) => update(e.target.checked)} />
        ) : choices[k] && typeof value === 'string' ? (
          <select value={value} onChange={(e) => update(e.target.value)}>
            {choices[k].map((v) => (
              <option key={v} value={v}>
                {ar ? (names[v] ?? v) : v}
              </option>
            ))}
          </select>
        ) : (
          <input
            required={!['programme', 'issuer'].includes(k)}
            maxLength={1200}
            type={typeof value === 'number' ? 'number' : 'text'}
            step="any"
            value={value}
            onChange={(e) =>
              update(typeof value === 'number' ? Number(e.target.value) : e.target.value)
            }
          />
        )}
      </label>
    );
  }
  const heading = t('قواعد فحص PDF', 'PDF measurement rules');
  return (
    <section className="pc-card">
      <h2 className="pc-card-title">{heading}</h2>
      {!spec && Object.keys(templates).length === 0 && (
        <button type="button" disabled={loading} onClick={() => void open()}>
          {loading ? '…' : t('عرض الإعدادات', 'View settings')}
        </button>
      )}
      {error && (
        <p role="alert">
          {t('تعذر تحميل القواعد. أعد المحاولة.', 'Could not load rules. Try again.')}
        </p>
      )}
      {!spec && Object.keys(templates).length > 0 && (
        <>
          <p>
            {t(
              'لا توجد قواعد إضافية لهذا الإصدار. تبدأ القوالب بجميع البنود معطّلة.',
              'No supplemental policy for this version. All template checks start disabled.',
            )}
          </p>
          {editable &&
            Object.entries(templates).map(([key, v]) => (
              <button key={key} type="button" onClick={() => setSpec(v)}>
                {t('إنشاء مسودة', 'Configure draft')} · {key}
              </button>
            ))}
        </>
      )}
      {spec && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (editable && !busy)
              void mutate(() => standardsApi.savePdfPolicy(org, standard, version, revision, spec));
          }}
        >
          <p>
            {editable
              ? t(
                  'تخص هذه القواعد الإصدار الحالي فقط. افصل الأسماء البديلة بعلامة |. عند تعديل القياسات راجع نصوص التصحيح. تبقى نتائج القواعد الإلزامية المحفوظة سارية.',
                  'Only this version is affected. Separate aliases with |. Review correction text when changing measurements. Recorded mandatory results remain in force.',
                )
              : t('للتعديل انسخ الإصدار إلى مسودة.', 'Clone the version to a draft to edit.')}
          </p>
          <fieldset disabled={!editable || busy}>
            <legend>{t('إعدادات القياس', 'Measurements')}</legend>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit,minmax(min(100%,15rem),1fr))',
                gap: '1rem',
              }}
            >
              {(['kind', 'language', 'style', 'degree'] as const).map((k) =>
                field(k, spec[k], true),
              )}
              {Object.entries(spec.params).map(([k, v]) => field(k, v))}
            </div>
          </fieldset>
          <p>
            <label>
              {t('البحث في البنود', 'Find a rule')}{' '}
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </p>
          {Object.entries(spec.rules)
            .filter(([k, r]) =>
              [k, r.titleAr, r.titleEn]
                .join(' ')
                .toLowerCase()
                .includes(query.trim().toLowerCase()),
            )
            .map(([id, r]) => (
              <details key={id}>
                <summary>
                  {r.enabled ? '✓' : '–'} <bdi>{id}</bdi> · {ar ? r.titleAr : r.titleEn}
                </summary>
                <fieldset disabled={!editable || busy}>
                  {(['enabled', 'standalone', 'customText'] as const).map((key, i) => (
                    <label key={key}>
                      <input
                        type="checkbox"
                        checked={r[key]}
                        onChange={(e) => edit(id, r, { [key]: e.target.checked })}
                      />
                      {
                        [
                          t('مفعّل', 'Enabled'),
                          t(
                            'إضافة بند مستقل ولو لم يرد ضمن بنود المعيار الأساسية',
                            'Include even without a base rule',
                          ),
                          t('تخصيص نص التقرير', 'Override report wording'),
                        ][i]
                      }
                    </label>
                  ))}
                  {(['titleAr', 'titleEn', 'fixAr', 'fixEn', 'reviewAr', 'reviewEn'] as const).map(
                    (key) => (
                      <p key={key}>
                        <label>
                          {key.startsWith('review')
                            ? t('إرشاد عند تعذّر القياس', 'When evidence is missing')
                            : key.startsWith('fix')
                              ? t('طريقة التصحيح', 'Correction')
                              : t('العنوان', 'Title')}{' '}
                          · {key.slice(-2)}
                          <textarea
                            dir={key.endsWith('Ar') ? 'rtl' : 'ltr'}
                            maxLength={1200}
                            required={!key.startsWith('review')}
                            value={r[key] ?? ''}
                            onChange={(e) =>
                              edit(id, r, {
                                [key]: e.target.value,
                                customText: !key.startsWith('review') || r.customText,
                              })
                            }
                          />
                        </label>
                      </p>
                    ),
                  )}
                </fieldset>
              </details>
            ))}
          {editable && (
            <button type="submit" disabled={busy}>
              {t('حفظ قواعد الفحص في المسودة', 'Save draft PDF rules')}
            </button>
          )}
        </form>
      )}
    </section>
  );
}
