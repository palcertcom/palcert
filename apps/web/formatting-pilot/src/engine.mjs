// Staging only. The normal static build has no consent control and denies all connections.
const labels = {
  BODY_NUMBER_REGRESSION: [
    'تراجع ترقيم الصفحات',
    'صحّح بداية الترقيم في المقطع اللاحق دون ترقيم الفاصل ظاهرياً.',
  ],
  FRONT_LETTER_SEQUENCE: ['ترتيب حروف المقدمة', 'اضبط تسلسل الحروف وفق دليل الجامعة.'],
  THIRD_PAGE_MISSING: [
    'الصفحة الثالثة مفقودة',
    'أدرج صفحة ثالثة فارغة بعد الغلاف والصفحة الثانية.',
  ],
  THIRD_PAGE_NOT_BLANK: [
    'الصفحة الثالثة غير فارغة',
    'انقل المحتوى دون حذفه وأزل الترويسة والتذييل من هذه الصفحة فقط.',
  ],
  INDEX_PAGE: ['اختلاف رقم الفهرس', 'تحقق من وجهة الرابط ثم حدّث الفهارس.'],
  VISIBLE_INSET: ['تجاوز الهامش', 'راجع الهوامش وحدود الطباعة في ملف المصدر.'],
  NOT_A4: ['مقاس الورق', 'اضبط حجم الورق على A4.'],
  CAPTION_FONT_SIZE: ['حجم خط التسمية', 'اضبط حجم خط رقم التسمية على 12 نقطة.'],
  FOOTER_OFFSET: ['انحراف التذييل', 'وسّط التذييل داخل مساحة النص.'],
};
export function incorporate(r, result, hash) {
  if (
    !hash ||
    result.sha256 !== hash ||
    result.pages !== r.total ||
    result.profile !== 'IUG_' + r.lang.toUpperCase() + '_PDF_LAYOUT_V1' ||
    result.status !== 'REVIEW_REQUIRED' ||
    typeof result.countDividers !== 'boolean' ||
    ![result.checked, result.matched, result.inferred, result.reviews].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    result.matched > result.checked ||
    !Array.isArray(result.conflicts) ||
    !Array.isArray(result.dividers)
  )
    throw new Error('ENGINE');
  const rows = Object.entries(result.issues).map(([code, pages]) => {
    if (
      !Object.hasOwn(labels, code) ||
      !Array.isArray(pages) ||
      !pages.length ||
      !pages.every(
        (p) =>
          Number.isInteger(p) &&
          p >= 1 &&
          (p <= r.total || (p === 3 && code === 'THIRD_PAGE_MISSING')),
      )
    )
      throw new Error('ENGINE');
    const [title, fix] = labels[code];
    return { code, pages, title, fix };
  });
  const summary =
    'محرك PalCert • تطابق ' +
    result.matched +
    ' من ' +
    result.checked +
    ' مدخلاً • أرقام مستنتجة ' +
    result.inferred +
    ' • ملاحظات ' +
    result.reviews;
  const policy =
    'الفواصل ' +
    (result.countDividers ? 'محسوبة' : 'مستبعدة') +
    ' في العد • فواصل غير محسومة ' +
    result.dividers.length +
    ' • تعارضات التسلسل ' +
    result.conflicts.length;
  const verdict = rows.length || r.verdict === 'fail' ? 'fail' : 'review';
  return { ...r, verdict, engine: { ...result, rows, summary, policy } };
}
export function consistent(a, b) {
  if (!a || !b) return !a && !b;
  return (
    a.profile === b.profile &&
    a.countDividers === b.countDividers &&
    a.matched === b.matched &&
    a.checked === b.checked &&
    a.inferred === b.inferred &&
    a.numbering === b.numbering &&
    b.reviews <= a.reviews &&
    JSON.stringify(a.conflicts) === JSON.stringify(b.conflicts) &&
    JSON.stringify(a.dividers) === JSON.stringify(b.dividers) &&
    b.rows.every((row) => row.pages.every((p) => a.issues[row.code]?.includes(p)))
  );
}
export async function inspect(r, blob, hash, signal) {
  const response = await globalThis.fetch('./inspect/' + r.lang, {
    method: 'POST',
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal,
    headers: {
      'Content-Type': 'application/pdf',
      'X-Source-Sha256': hash,
      'X-PalCert-Consent': 'stage-v1',
    },
    body: blob,
  });
  if (!response.ok) throw new Error('ENGINE');
  return incorporate(r, await response.json(), hash);
}
