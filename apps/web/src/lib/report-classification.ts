import type { Locale } from '@/i18n/locales';
import type { Checklist } from './unified-check';

type Advice = readonly [string, string];
const editableText: Advice = [
  'صدّر من الملف الأصلي مع تضمين الخطوط، ثم تأكد من إمكانية تحديد النص ونسخه بالترتيب الصحيح.',
  'Export from the source with embedded fonts. Select and copy the text to verify its reading order.',
];
const bibliography: Advice = [
  'ضع عنوان القائمة في سطر مستقل واجعل كل مرجع فقرة نصية مستقلة. جرّب نسخ مرجع كامل من ملف PDF.',
  'Give the list a separate heading and each reference its own text paragraph. Try copying one complete entry from the PDF.',
];
function nextStep(id: string, ar: boolean) {
  let advice: Advice | undefined;
  if (!advice && /^(PDF\.INSET\.|PAGE\.)/.test(id))
    advice = [
      'راجع إعداد الصفحة في كل مقطع، ثم صدّر بالحجم الأصلي دون تحجيم وافحص أبعاد الصفحات في ملف PDF.',
      'Check page setup in each section, export at actual size without scaling and inspect the PDF page dimensions.',
    ];
  if (!advice && /^(APA|CHI|HUM|REF|AUDIT)\./.test(id)) advice = bibliography;
  if (!advice && /^(FRONT|HEAD|LISTS|TABLE|FIG)\./.test(id))
    advice = [
      'راجع موضع العنوان ونمطه في المصدر، ثم ابحث عنه في الصفحة الفعلية بعد التصدير وتأكد من إمكانية نسخه.',
      'Check the heading or caption style and location in the source. Find and copy it on the actual exported page.',
    ];
  return (advice ?? editableText)[ar ? 0 : 1];
}

// Apply the reporting policy only after applicability and all measurement
// overrides have settled. The archived evidence and decision stay immutable.
export function classifyReport(report: Checklist, locale: Locale) {
  const ar = locale === 'ar';
  const items = report.items.map((row) => {
    if (row.state !== 'review') return row;
    // The document-wide missing-list diagnostic repeats the title and
    // generic hint. Replace that hint only, keeping any location evidence.
    const original = row.note.replace(/^(تعذّر القياس|Unverified)\s*•\s*/u, '').trim();
    const detail =
      report.profileKind &&
      row.id === 'AUDIT.NO_LIST' &&
      original.startsWith('المستند ' + row.title + ' • ')
        ? ''
        : original;
    const reason = ar ? 'لم تثبت المطابقة.' : 'Compliance could not be verified.';
    // Generic standards own both the rule and its correction, even when a
    // code happens to coincide with an institutional guide.
    const remedy =
      report.reviewAdvice?.[row.id] ??
      (report.profileKind
        ? nextStep(row.id, ar)
        : detail
          ? ''
          : ar
            ? 'راجع متطلبات البند مع المؤسسة.'
            : 'Check this requirement with the institution.');
    const note = [reason, detail, remedy].filter(Boolean).join(' ');
    return { ...row, state: 'fail' as const, note };
  });
  const pass = items.filter((r) => r.state === 'pass').length;
  const fail = items.length - pass;
  const passed = report.passed && pass > 0 && fail === 0;
  return {
    ...report,
    items,
    totals: { pass, fail },
    passed,
    verdict: passed ? report.verdict : ar ? 'لم يجتز الفحص' : 'Did not pass the check',
    summary: !items.length
      ? report.summary
      : ar
        ? `مطابق ${pass}   •   غير مطابق ${fail}`
        : `Passed ${pass}   •   Failed ${fail}`,
    scope: ar
      ? 'فحص تنسيق PDF فقط. يُصنّف البند غير مطابق إذا ثبتت المخالفة أو لم تكفِ الأدلة لإثبات المطابقة.'
      : 'PDF formatting only. A failed item indicates a detected violation or insufficient evidence of compliance.',
  };
}
