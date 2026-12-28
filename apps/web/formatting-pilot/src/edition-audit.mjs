// Additional rules of the authenticated IUG 1.7 edition. Keep strings and font
// runs in the page reader. Only states, page indices and counts leave it.
const fold = (s) =>
  s
    .normalize('NFKC')
    .replace(/[إأآ]/gu, 'ا')
    .replace(/[\u064b-\u065f\u0640]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
const tables = /^(?:list of tables|(?:قائمة|فهرس) الجداول)\s*[:.]?$/iu;
const otherIndex =
  /^(?:table of contents|contents|list of (?:figures|illustrations|appendices|abbreviations)|(?:قائمة|فهرس) (?:الاشكال|الصور|المحتويات|الملاحق|الاختصارات|المختصرات)|المحتويات|acknowledge?ments?|الشكر والتقدير|الاهداء|dedication|abstract|الملخص)\s*[:.]?$/iu;
const startHeading =
  /^(?:(?:chapter\s+(?:one|1|i)|الفصل (?:الاول|1))(?:$|\s*[:.\-–—]\s*\p{L})|(?:1(?:\.0)?[.\s:–—-]*)?(?:introduction|(?:ال)?مقدمة)\s*[.:]?$)/iu;
const combined =
  /^(?:list of (?:tables and figures|figures and tables)|(?:قائمة|فهرس) (?:الجداول والاشكال|الاشكال والجداول))\s*[.:]?$/iu;

export function sectionEvidence(lines, raw, summary) {
  const text = lines.map((l) => fold(l.reading ?? l.text));
  const head = text[0] || '';
  const at = text.findIndex((t) => tables.test(t) || combined.test(t));
  const conflict =
    at >= 0 &&
    (at !== 0 ||
      combined.test(head) ||
      text.slice(1).some((t) => otherIndex.test(t) || startHeading.test(t)));
  return {
    start: !summary.index && !lines[0]?.cell && startHeading.test(head),
    divider:
      !summary.letter &&
      lines.length <= 2 &&
      /^(chapter (?:one|i|1)|الفصل (?:الاول|1))$/iu.test(head),
    tables: at >= 0,
    conflict,
    tableEntry: text.some((t) => /^(?:table|جدول)\s*[(]?\d|[.…]{2,}\s*\d+$/iu.test(t)),
    otherIndex: otherIndex.test(head),
    nextSection: text.slice(1).some((t) => otherIndex.test(t) || startHeading.test(t)),
    eastern: raw.some((t) => /[٠-٩۰-۹]/u.test(t.str)),
    text: raw.some((t) => /[\p{L}\p{N}]/u.test(t.str)),
  };
}

function roman(i) {
  return (
    'X'.repeat(Math.floor(i / 10)) +
    ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][i % 10]
  );
}
const arabicLetters = 'أبتثجحخدذرزسشصضطظعغفقكلمنهوي';
export function pageAudit(pages, language) {
  const result = {};
  const ev = (p) => p.digital?.edition;
  const put = (id, state, ps) => {
    result[id] = { state, pages: ps.map((p) => p.page) };
  };
  const eastern = pages.filter((p) => ev(p)?.eastern);
  const unreadable = pages.filter((p) => !p.blank && !p.emptySheet && !ev(p)?.text);
  if (eastern.length) put('NUMBER.WESTERN', 'fail', eastern);
  else if (unreadable.length || !pages.length) put('NUMBER.WESTERN', 'review', unreadable);
  else put('NUMBER.WESTERN', 'pass', []);
  const first = pages.find((p) => p.page > 3 && ev(p)?.start);
  const start = first && ev(first).divider ? pages[first.page] : first;
  const front = pages.filter((p) => p.page >= 4 && p.page < (first?.page ?? Infinity));
  const alpha = language === 'AR';
  const wrong = front.filter((p, i) => p.letter !== (alpha ? arabicLetters[i] : roman(i + 1)));
  if (!first || !front.length || front.length > (alpha ? arabicLetters.length : 39))
    put('NUMBER.FRONT', 'review', front);
  else put('NUMBER.FRONT', wrong.length ? 'fail' : 'pass', wrong.length ? wrong : front);
  const early = pages
    .filter((p) => p.page < (first?.page ?? 4))
    .filter((p) => /^\d+$/.test(p.letter || ''));
  if (!start) {
    put('NUMBER.START', 'review', early);
    put('NUMBER.BODY', 'review', []);
  } else {
    const valid = start.letter === '1' && !early.length;
    put('NUMBER.START', valid ? 'pass' : 'fail', [...early, start]);
    // A blank chapter divider before the first numbered page is outside the sequence.
    const body = pages.slice(start.page - 1);
    const gaps = body.filter(
      (p, i) => !(p.separator && !p.letter && i > 0) && p.letter !== String(i + 1),
    );
    put('NUMBER.BODY', gaps.length ? 'fail' : 'pass', gaps);
  }
  const listings = front.filter((p) => ev(p)?.tables);
  const shared = [];
  let inTables = false;
  for (const p of front) {
    if (ev(p)?.otherIndex) inTables = false;
    if (ev(p)?.tables) inTables = true;
    if (ev(p)?.conflict || (inTables && ev(p)?.nextSection)) shared.push(p);
  }
  const hasTable = pages.some((p) => p.digital?.captions?.some((c) => c.type === 'table'));
  if (shared.length) put('LISTS.TABLE.PAGE', 'fail', shared);
  else if (listings.length) {
    const list = listings[0];
    const next = front.find((p) => p.page > list.page && ev(p)?.otherIndex);
    const hasEntry =
      listings.some((p) => p.rows?.length || p.digital?.edition?.tableEntry) ||
      front.some(
        (p) =>
          p.page > list.page && p.page < (next?.page ?? Infinity) && p.digital?.edition?.tableEntry,
      );
    put('LISTS.TABLE.PAGE', first && hasEntry ? 'pass' : 'review', listings);
  } else if (hasTable) put('LISTS.TABLE.PAGE', first ? 'fail' : 'review', []);
  return result;
}

// Determine style on each field separately, including fields crossing PDF
// font subsets, lines and pages. Punctuation and spaces are not evidence.
const dated = /\(\s*(?:(?:1[0-9]|20)\d\d[a-z]?|n\.\s*d\.|د\.?\s*ت\.?)\s*\)\s*[.۔،,]?\s*/iu;
const thesis =
  /(?:رسالة\s+(?:ال)?(?:ماجستير|دكتوراه)|اطروحة\s+(?:ال)?دكتوراه|(?:doctoral|ph\.?\s*d\.?)\s+(?:dissertation|thesis)|master[·’']?s?\s+thesis)/iu;
const journal = /[.۔?!؟]\s+([^.;\n]{2,180}?)\s*[,،]\s*(\d{1,5})(?=\s*(?:\(|[,،:]|$))/du;
const publisher =
  /(?:\b(?:press|publishing|publishers?|books|routledge|springer|wiley|elsevier|pearson|sage|palgrave|macmillan|penguin|mcgraw.hill|crc|oxford university press)\b|دار\s+|مكتبة\s+|للنشر|مطبعة\s+)/iu;
function inspect(text, marks, emit) {
  const when = dated.exec(text);
  if (!when) return;
  const base = when.index + when[0].length;
  const rest = text.slice(base);
  const italic = (a, b) => {
    let seen = false,
      unknown = false;
    for (let n = base + a; n < base + b; n++) {
      if (!/[\p{L}\p{N}]/u.test(text[n])) continue;
      seen = true;
      if (marks[n] === false) return 'fail';
      if (marks[n] !== true) unknown = true;
    }
    return seen && !unknown ? 'pass' : 'review';
  };
  const type = thesis.exec(rest);
  if (type) {
    const prefix = rest.slice(0, type.index);
    const open = prefix.lastIndexOf('[');
    const end = rest.indexOf(']', type.index + type[0].length);
    const bracket =
      open >= 0 && end >= 0 && end - open <= 260 && !rest.slice(open + 1, end).includes('[');
    const desc = bracket ? rest.slice(open + 1, end) : '';
    const unpublished = /unpublished|غير\s+منشور/iu;
    const valid =
      bracket &&
      (!unpublished.test(rest) || unpublished.test(desc)) &&
      (!unpublished.test(desc) ||
        /(?:unpublished\s+(?:master|doctoral|ph)|(?:ماجستير|دكتوراه)\s+غير\s+منشور)/iu.test(desc));
    const stop = bracket ? open : prefix.replace(/(?:[\s([.،,]*)(?:unpublished\s*)?$/iu, '').length;
    emit('APA.THESIS.TITLE', italic(0, stop));
    emit('APA.THESIS.BRACKETS', valid ? 'pass' : 'fail');
    return;
  }
  const article = journal.exec(rest);
  if (article) {
    emit('APA.JOURNAL.NAME', italic(...article.indices[1]));
    emit('APA.JOURNAL.VOLUME', italic(...article.indices[2]));
    return;
  }
  // Exclude chapters, web pages and unidentified entries. A generic
  // author/date alone cannot establish that a cited work is a book.
  const tail = rest
    .replace(/\s*https?:\/\/\S+\s*$/iu, '')
    .trim()
    .replace(/[.۔]$/u, '');
  const split = tail.search(/[.۔]\s+[^.۔]+$/u);
  if (
    split > 0 &&
    publisher.test(tail.slice(split + 1)) &&
    !/(?:\bIn\s+|\bEds?\.|\bpp\.|\sفي\s)/iu.test(tail.slice(0, split))
  ) {
    const title = tail
      .slice(0, split)
      .replace(/\s*\([^()]{1,80}(?:ed\.|edition|طبعة|ط\.)[^()]*\)\s*$/iu, '');
    emit('APA.BOOK.TITLE', italic(0, title.length));
  }
}

export function referenceTypography() {
  let active = false,
    text = '',
    marks = [],
    pages = [],
    overflow = false;
  const results = {};
  const flush = () => {
    if (!text && !overflow) return;
    const emit = (id, state) => {
      const row = (results[id] ??= { state: 'pass', pages: [], count: 0 });
      row.count++;
      if (state !== 'pass') {
        if (row.state !== 'fail') row.state = state;
        for (const p of pages) if (!row.pages.includes(p)) row.pages.push(p);
      }
    };
    if (overflow) emit('APA.STYLE.COVERAGE', 'review');
    else inspect(text, marks, emit);
    text = '';
    marks = [];
    pages = [];
    overflow = false;
  };
  return {
    page(lines, summary) {
      if (summary.index) return;
      for (const line of lines) {
        const heading = fold(line.reading ?? line.text);
        if (
          /^(?:(?:the )?(?:reference list|references|bibliography)|(?:قائمة )?(?:المراجع|المصادر)(?: والمراجع)?)(?: (?:العربية|الاجنبية))?\s*[:.]?$/iu.test(
            heading,
          )
        ) {
          flush();
          active = true;
          continue;
        }
        if (!active) continue;
        if (/^(?:appendix(?:\s|$)|appendices\b|الملحق|الملاحق|ملحق\s)/iu.test(heading)) {
          flush();
          active = false;
          continue;
        }
        const year = dated.exec(heading);
        if (year && year.index < 240 && (year.index > 0 || dated.test(text))) flush();
        if (!pages.includes(summary.page)) pages.push(summary.page);
        for (const part of line.parts) {
          const token = fold(part.s);
          if (text.length + token.length > 4096) {
            overflow = true;
            break;
          }
          if (text) {
            text += ' ';
            marks.push(null);
          }
          text += token;
          for (let i = 0; i < token.length; i++) marks.push(part.italic);
        }
      }
    },
    finish() {
      flush();
      return results;
    },
  };
}

// These definitions extend the existing guide projection. Never replace a
// decision recorded by the server, including one with a matching rule code.
export function editionRules(language, style, t) {
  const alpha = language === 'AR';
  const rules = {
    'NUMBER.FRONT': alpha
      ? [
          t('ترقيم التمهيديات هجائيًا (أ، ب، ت، ث)', 'Arabic preliminary numbering (أ، ب، ت، ث)'),
          t(
            'ابدأ بالملخص الأول بالحرف أ وتابع ب، ت، ث حتى نهاية الفهارس. افصل الغلاف والإقرار والحكم عن هذا المقطع.',
            'Start the first abstract at أ and continue ب، ت، ث through the lists. Exclude cover and approval pages.',
          ),
        ]
      : [
          t(
            'ترقيم التمهيديات بالرومانية (I، II، III، IV)',
            'Roman preliminary numbering (I, II, III, IV)',
          ),
          t(
            'ابدأ بالملخص الأول بالرقم I وتابع II، III، IV حتى نهاية الفهارس. افصل الغلاف والإقرار والحكم عن هذا المقطع.',
            'Start the first abstract at I and continue II, III, IV through the lists. Exclude cover and approval pages.',
          ),
        ],
    'NUMBER.START': [
      t('بدء الترقيم بالرقم 1 من المقدمة (الفصل الأول)', 'Introduction (Chapter One) starts at 1'),
      t(
        'أضف فاصل مقطع قبل المقدمة، وألغِ ربط التذييل بالسابق، واختر نمط 1، 2، 3 وابدأ من 1. أبقِ التمهيديات في مقطع مستقل.',
        'Insert a section break before the introduction. Unlink the footer and start numbering at 1. Keep preliminary pages in their own section.',
      ),
    ],
    'NUMBER.BODY': [
      t('استمرار تسلسل أرقام المتن', 'Continuous body page numbers'),
      t(
        'اختر متابعة الترقيم من المقطع السابق بعد الفصل الأول، وراجع الأرقام المفقودة والمكررة.',
        'Continue numbering from the previous section after Chapter One. Check for missing and repeated labels.',
      ),
    ],
    'NUMBER.WESTERN': [
      t(
        'الأرقام الإنجليزية من 0 إلى 9 في كامل الرسالة',
        'Western digits (0–9) throughout the thesis',
      ),
      t(
        'استبدل أرقامًا مثل ١٢٣ و۱۲۳ بنظائرها 123 في النص والجداول والحقول والتذييلات والمراجع. حدّث الفهارس وأعد تصدير PDF.',
        'Replace ٠–٩ and ۰–۹ with 0–9 in text, tables, fields, footers and references. Refresh the lists and export the PDF again.',
      ),
    ],
    'LISTS.TABLE.PAGE': [
      t('فهرس الجداول في صفحة مستقلة', 'List of tables on a separate page'),
      t(
        'أدرج فاصل صفحة قبل عنوان فهرس الجداول وبعد آخر مدخل. لا تجمعه مع المحتويات أو الأشكال. يمكن أن يمتد الفهرس لعدة صفحات.',
        'Insert a page break before the list of tables and after its last entry. Keep contents and figures separate. The list may span several pages.',
      ),
    ],
  };
  if (style === 'APA7')
    Object.assign(rules, {
      'APA.BOOK.TITLE': [
        t('APA 7 • ميل عنوان الكتاب', 'APA 7 • Italic book title'),
        t(
          'اجعل عنوان الكتاب والعنوان الفرعي بالمائل، واترك الطبعة واسم الناشر بخط عادي.',
          'Italicize the book title and subtitle. Keep edition and publisher in regular type.',
        ),
      ],
      'APA.THESIS.TITLE': [
        t('APA 7 • ميل عنوان الرسالة أو الأطروحة', 'APA 7 • Italic thesis or dissertation title'),
        t(
          'اجعل عنوان رسالة الماجستير أو أطروحة الدكتوراه بالمائل دون وصف الدرجة والجامعة.',
          'Italicize the thesis or dissertation title. Exclude the description and institution.',
        ),
      ],
      'APA.THESIS.BRACKETS': [
        t('APA 7 • وصف الرسالة بين معقوفين', 'APA 7 • Thesis description in square brackets'),
        t(
          'ضع الوصف بعد العنوان بين معقوفين. لغير المنشور استخدم [رسالة ماجستير غير منشورة] أو [أطروحة دكتوراه غير منشورة]. للمنشور اذكر الدرجة والجامعة وفق المصدر.',
          'Use square brackets after the title. For unpublished work use [Unpublished master’s thesis] or [Unpublished doctoral dissertation]. For published work include degree and institution as appropriate.',
        ),
      ],
      'APA.JOURNAL.NAME': [
        t('APA 7 • ميل اسم المجلة', 'APA 7 • Italic journal title'),
        t(
          'اجعل اسم المجلة بالمائل واترك عنوان المقالة بخط عادي.',
          'Italicize the journal name. Keep the article title in regular type.',
        ),
      ],
      'APA.JOURNAL.VOLUME': [
        t('APA 7 • ميل رقم المجلد', 'APA 7 • Italic journal volume'),
        t(
          'اجعل رقم المجلد بالمائل دون رقم العدد بين القوسين أو الصفحات.',
          'Italicize the volume number. Keep the issue in parentheses and page range in regular type.',
        ),
      ],
      'APA.STYLE.COVERAGE': [
        t('APA 7 • التحقق من تنسيق المراجع', 'APA 7 • Reference style coverage'),
        t(
          'افصل مداخل المراجع في فقرات قابلة للنسخ وراجع نوع المصدر وتنسيقه.',
          'Use a separate searchable paragraph per entry. Verify its source type and formatting.',
        ),
      ],
    });
  return rules;
}
