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
const corrections: Record<string, Advice> = {
  'COVER.FIELDS': [
    'اكتب البيانات في أسطر مستقلة خارج صورة الشعار، ثم ابحث عن اسم الجامعة والكلية في الصفحة الأولى.',
    'Keep the labels on separate lines outside the logo. Search the first page for the university and faculty names.',
  ],
  'COVER.SUPERVISOR': [
    'ضع عبارة الإشراف قبل الاسم في نص الغلاف. تأكد من ظهور العبارة والاسم معًا عند النسخ من الصفحة الأولى.',
    'Place the supervision label before the name. Check that both copy together from the first page.',
  ],
  'COVER.TITLE.AR': editableText,
  'COVER.TITLE.EN': editableText,
  'COVER.AUTHOR': editableText,
  'COVER.DEGREE': editableText,
  'COVER.DATE': editableText,
  'MATH.COVER': [
    'راجع حقول الجامعة والدرجة في قالب LaTeX، ثم أعد التجميع وتأكد من إمكانية نسخ الحقلين من الغلاف.',
    'Check the university and degree fields in the LaTeX template. Recompile and copy both fields from the cover.',
  ],
  'MATH.DECL': [
    'راجع استدعاء ملف الإقرار في المصدر مرة واحدة وتحقق من إمكانية البحث عن عنوانه بعد التجميع.',
    'Include the declaration file once and search for its heading in the compiled PDF.',
  ],
  'MATH.DECISION': [
    'راجع إدراج صفحة الحكم الرسمية مرة واحدة وعنوانها في النسخة المجمّعة. لا تعدّل التوقيعات.',
    'Check for one official approval page and a searchable heading in the compiled PDF. Preserve all signatures.',
  ],
  'MATH.ABSTRACT': [
    'راجع ترميز النص العربي في مصدر LaTeX. أعد التجميع وجرّب نسخ عنوان الملخص وأول سطر منه.',
    'Check Arabic text encoding in LaTeX. Recompile and copy the abstract heading and its first line.',
  ],
  'ABSTRACT.LENGTH': [
    'استخدم فاصل صفحة بين الملخصين وبعد الملخص الثاني. افحص أول سطر وآخر سطر لكل ملخص في النسخة المصدّرة.',
    'Use page breaks between the abstracts and after the second. Inspect the first and last lines of each in the export.',
  ],
  'ABSTRACT.ORDER': [
    'ضع عنوان كل ملخص في سطر مستقل بلغة الملخص وتحقق من ترتيب الصفحتين عند التصدير.',
    'Give each abstract a separate heading in its language and check the exported page order.',
  ],
  'ABSTRACT.AR.MIN': [
    'انسخ متن الملخص وحده وتحقق من عدد الكلمات ومن عدم التصاقها عند استخراج النص العربي.',
    'Copy just the abstract body and check the word count and spacing of extracted Arabic words.',
  ],
  'FRONT.ACK': [
    'افصل صفحة الشكر بفاصل صفحة، ثم تحقّق من موضع عنوانها في النسخة المصدّرة خارج الفهرس.',
    'Use a page break for acknowledgements. Locate the actual heading outside the contents in the exported file.',
  ],
  'FRONT.RESERVED': [
    'افحص الصفحة الثالثة في عرض الصفحات المصغّرة وراجع إعدادات الترويسة والتذييل الخاصة بهذا المقطع.',
    'Inspect the third thumbnail and check the header and footer settings of that section.',
  ],
  'NUMBER.FRONT': [
    'افصل التمهيديات عن المتن بفاصل مقطع، واضبط نمط الترقيم في تذييله. راجع أول صفحتين مرقمتين وآخر صفحة قبل المتن.',
    'Separate the front matter with a section break. Set its footer numbering style and check the first two numbered pages and the last preliminary page.',
  ],
  'NUMBER.BODY': [
    'استخدم حقل رقم الصفحة في التذييل. اضبط بداية المقطع الأول ثم اختر متابعة الترقيم في المقاطع التالية وراجع الانتقال بينها.',
    'Insert a page-number field in the footer. Set the starting number, continue numbering across later sections and check each transition.',
  ],
  'NUMBER.PLACE': [
    'حدّد فقرة رقم الصفحة وأزل المسافات وعلامات الجدولة اليدوية. قارن موقع الرقم بمنتصف المسافة بين هامشي المتن.',
    'Remove manual spaces and tabs from the page-number paragraph. Compare its position with the midpoint between the text margins.',
  ],
  'TOC.MATCH': [
    'حدّث الفهرس كاملًا ثم افتح روابط المداخل وقارن كل رقم برقم الصفحة المطبوع عند العنوان.',
    'Update the entire contents table. Follow each link and compare the listed number with the printed number at its heading.',
  ],
  'LISTS.MATCH': [
    'حدّث تسميات العناصر وفهارسها ثم افتح كل رابط وتحقق من رقم العنصر ورقم الصفحة.',
    'Refresh captions and their lists. Follow each link and check the caption number and page number.',
  ],
  'ORDER.END': [
    'استخدم نمط عنوان مستقل لكل قسم وابحث عن العناوين بعد آخر فصل للتأكد من ترتيبها الفعلي.',
    'Apply a heading style to each section and find the headings after the final chapter to verify their actual order.',
  ],
  'BODY.FONT': editableText,
  'BODY.SIZE': editableText,
  'BODY.INDENT': [
    'عدّل المسافة البادئة للسطر الأول في نمط الفقرة واحذف المسافات اليدوية في بدايتها.',
    'Set the first-line indent in the paragraph style and remove manual leading spaces.',
  ],
  'REF.GAP': [
    'اجعل كل مرجع فقرة واحدة. اضبط التباعد بعد الفقرة بدل إدخال أسطر فارغة وقارن نهاية مرجع ببداية التالي.',
    'Use one paragraph per entry. Set spacing after the paragraph instead of inserting empty lines. Check consecutive entries.',
  ],
  'REF.AR.INDENT': [
    'حدّد فقرات القائمة واختر مسافة بادئة معلّقة من إعدادات الفقرة. تأكد أن الإزاحة تبدأ من السطر الثاني.',
    'Select the list paragraphs and choose a hanging indent. Verify that the offset starts on the second line.',
  ],
  'APA.NAMES': [
    'طابق ترتيب الأسماء مع المصدر ثم جرّب نسخها مع المرجع.',
    'Compare names and their order against the original source. Verify that author names copy with the rest of the entry.',
  ],
  'APA.YEAR': [
    'طابق التاريخ مع الأصل دون تخمينه.',
    'Locate the date in the entry and compare it with the citation. Do not invent a missing date.',
  ],
  'APA.QUOTE': [
    'ضع المحدد بجوار الاقتباس وطابقه مع الأصل.',
    'Find the end of each quotation and compare the locator in the adjacent citation with the original source.',
  ],
  'APA.ORDER': [
    'افصل المداخل بفقرات قبل فرز كل لغة.',
    'Separate entries into paragraphs. Within each language group compare the start of each entry with the previous one.',
  ],
  'APA.SOURCE': [
    'اجمع بيانات كل مرجع في فقرة واحدة.',
    'Compare each entry with the original publication record. Keep the source details in the same paragraph as the entry.',
  ],
  'APA.DOI': [
    'احذف فواصل الأسطر داخل الرابط وافتحه للتحقق من وجهته.',
    'Compare each existing DOI with the publisher record, remove internal line breaks and open the exported link.',
  ],
  'CHI.NOTES': [
    'استخدم الحواشي التلقائية. اتبع رقم الإحالة إلى الحاشية ثم ارجع منها إلى الموضع نفسه في المتن.',
    'Use automatic notes. Follow each callout to its note and back to the same passage.',
  ],
  'HUM.NOTE': [
    'راجع إعداد إعادة الترقيم في الحواشي التلقائية، ثم قارن آخر إحالة في الصفحة بأول إحالة في الصفحة التالية.',
    'Check the automatic footnote restart setting and compare the last callout on a page with the first on the next.',
  ],
  'CITATION.REGION.PDF': bibliography,
  'CITATION.TARGET.PDF': [
    'حدّث الإحالات في الملف الأصلي واحتفظ بالروابط عند التصدير، ثم افتح كل رابط للتحقق من وجهته.',
    'Refresh cross-references and preserve links during export. Open each link to check its destination.',
  ],
  'AUDIT.NO_LIST': [
    'ضع «المراجع» أو «References» في سطر مستقل خارج الجداول. اجعل كل مرجع فقرة نصية مستقلة، ثم جرّب نسخ أول مرجع من ملف PDF.',
    'Put “References” or “المراجع” on its own line outside tables. Use a text paragraph per entry, then try copying the first reference from the PDF.',
  ],
  'CHI.FULL': [
    'افتح أول حاشية لكل مصدر وقارن بياناتها بصفحة النشر، ثم راجع موضع النص المقتبس في المصدر.',
    'Compare the first note for each work with the publication record and check the passage locator in the source.',
  ],
  'CHI.SHORT': [
    'طابق كل صيغة مختصرة مع الحاشية الكاملة. أضف من العنوان ما يميّز الأعمال المتشابهة عند الحاجة.',
    'Match each short note to its full note. Use enough of the title to distinguish similar works.',
  ],
  'HUM.REPEAT': [
    'راجع أول حاشية بعد كل فاصل صفحة وتأكد من وضوح المصدر الذي تحيل إليه.',
    'Check the first note after each page break and verify that the cited source is identifiable.',
  ],
  'HUM.SOURCE': [
    'افتح الحاشية من رقمها وطابق بياناتها مع المصدر ثم جرّب نسخ بياناتها كاملة من ملف PDF.',
    'Open the note from its callout, compare it with the source, then copy the full note from the PDF.',
  ],
  'HUM.SCRIPTURE': [
    'قارن الإحالة بالمصدر المعتمد وتحقق من إمكانية نسخ اسم السورة ورقم الآية معًا دون تغيير النص.',
    'Verify the locator against the approved source and check that the chapter and verse number copy together without altering the text.',
  ],
  'APA.SPECIAL': [
    'راجع الإحالة في موضعها بالمتن وطابق بياناتها مع الأصل دون اختلاق معلومات ناقصة.',
    'Locate the citation in the body and verify its details against the source without inventing missing data.',
  ],
  'APA.TRANSLATED': [
    'ميّز تاريخ الأصل من تاريخ الترجمة عند توفرهما، وطابق البيانات مع النسخة التي قرأتها.',
    'Distinguish original and translation dates when available. Compare the details with the edition consulted.',
  ],
  'AUDIT.SCOPE': bibliography,
  'AUDIT.UNREAD': editableText,
};

function nextStep(id: string, ar: boolean) {
  let advice = Object.hasOwn(corrections, id) ? corrections[id] : undefined;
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
    const remedy = report.profileKind
      ? nextStep(row.id, ar)
      : detail
        ? ''
        : ar
          ? 'راجع متطلبات البند مع المؤسسة.'
          : 'Check this requirement with the institution.';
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
