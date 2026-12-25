// Deterministic, supplementary checks. Return positions and guidance, never source text.
const heading =
  /^(?:references?|bibliography|works cited|literature cited|(?:قائمة )?(?:المراجع|المصادر)(?: و(?:المراجع|المصادر))?(?: العربية| الاجنبية)?)\s*[:.]?$/iu;
const end =
  /^(?:appendi(?:x|ces)|annex(?:es)?|الملاحق|ملحق|السيرة الذاتية|acknowledg(?:e)?ments)(?:\s|$)/iu;
const date = /\b((?:1[0-9]|20)\d{2}[a-z]?|n\.d\.)(?!\w)/iu;
const marker = /^\[(\d{1,5})\]\s*/u;
const apaDate = /\(((?:1[0-9]|20)\d{2}[a-z]?|n\.d\.)(?:[,،]\s*[^()]{1,45})?\)/iu;
const surname = /^[\p{L}\p{M}’'-]+(?:\s+[\p{L}\p{M}’'-]+){0,5}[\s]*[,،]/u;
const noteStyles = new Set(['CHICAGO17NB', 'CHICAGO18NB']);
const authorDates = new Set(['CHICAGO17AD', 'CHICAGO18AD', 'APA6', 'APA7']);

function normal(s) {
  return s
    .normalize('NFKC')
    .replace(/[\u0640\u200b-\u200f\u202a-\u202e\u2066-\u2069]|[\u064b-\u065f]/gu, '')
    .replace(/[٠-٩۰-۹]/gu, (n) => String(n.charCodeAt(0) & 15))
    .replace(/\s+/gu, ' ')
    .trim();
}
function key(s) {
  return s
    .toLowerCase()
    .replace(/[أإآ]/gu, 'ا')
    .replace(/[’']/gu, '')
    .replace(/[^\p{L}\p{N}-]+/gu, ' ')
    .trim();
}
function first(text) {
  const author = text.split(/[,،]/u, 1)[0].trim();
  return key(author.split(/\s+(?:&|and|et al\.?|وآخرون|واخرون|و)(?:\s+|$)/iu, 1)[0]);
}
function group(items, keyOf) {
  const out = new Map();
  items.forEach((item) => {
    const k = keyOf(item);
    if (!k) return;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(item);
  });
  return out;
}
// Accept hanging indentation only with two stable, well separated line
// origins and repeated citation starts. Fall back for mixed or flat layouts.
function hangingStarts(lines) {
  const sections = group(
    lines.filter((l) => !/^\d{1,5}$/.test(l.text)),
    (l) => l.section + 1,
  );
  const result = new Map();
  for (const rows of sections.values()) {
    if (rows.length < 6) continue;
    const rtl =
      rows.filter((r) => /^[\s\d.()[\]]*\p{Script=Arabic}/u.test(r.text)).length > rows.length / 2;
    const edge = (r) => (rtl ? -r.right : r.left);
    const coords = rows.map(edge).sort((a, b) => a - b);
    if (!coords.every(Number.isFinite)) continue;
    const first = coords[0],
      indent = coords.at(-1);
    if (
      indent - first < 8 ||
      indent - first > 60 ||
      coords.some((x) => x - first > 2 && indent - x > 2)
    )
      continue;
    const starts = rows.filter((r) => edge(r) - first <= 2);
    if (starts.length < 3 || rows.length - starts.length < 3 || starts[0] !== rows[0]) continue;
    const recognizable = starts.filter(
      (r) => surname.test(r.text) || date.test(r.text) || marker.test(r.text),
    );
    if (recognizable.length < starts.length * 0.6) continue;
    for (const r of rows) result.set(r, edge(r) - first <= 2);
  }
  return result;
}
function entries(lines, format, style) {
  const geometry = format === 'PDF' ? hangingStarts(lines) : new Map();
  const out = [];
  for (const item of lines) {
    if (/^\d{1,5}$/.test(item.text)) continue;
    const prev = out.at(-1);
    // Paragraph boundaries in a DOCX are stronger than PDF line breaks.
    const starts =
      marker.test(item.text) ||
      (geometry.get(item) ??
        (style !== 'IEEE' &&
          (surname.test(item.text) ||
            (authorDates.has(style) &&
              date.test(item.text.slice(0, 120)) &&
              !/^(?:https?:|doi:|vol\.|pp\.|[0-9])/iu.test(item.text)))));
    if (
      prev &&
      item.section === prev.section &&
      !starts &&
      (format === 'PDF' || /^(?:https?:|doi:)/iu.test(item.text))
    ) {
      prev.text += ' ' + item.text;
      if (prev.text.length > 5000) throw new Error('ENTRY_SIZE');
    } else {
      if (out.length >= 1500) throw new Error('ENTRY_LIMIT');
      out.push({ ...item, n: out.length + 1 });
    }
  }
  return out;
}
function parseEntry(item, style) {
  const number = marker.exec(item.text)?.[1];
  const text = item.text.replace(marker, '');
  const year = (style.startsWith('APA') ? apaDate.exec(text) : null) ?? date.exec(text);
  const author = first(text.slice(0, year?.index ?? text.length));
  const doi = /\b10\.\d{4,9}\/[^\s<>"]+/iu
    .exec(text)?.[0]
    .replace(/[.,;،]+$/u, '')
    .toLowerCase();
  return { ...item, number, author, year: year?.[1].toLowerCase(), when: year, doi, body: text };
}

function citations(lines, style, byName, issue) {
  const list = [];
  function record(c) {
    if (list.length >= 6000) throw new Error('CITATION_LIMIT');
    list.push(c);
  }
  for (const { text, where } of lines) {
    if (style === 'IEEE') {
      for (const m of text.matchAll(
        /\[(\d{1,5}(?:\s*[,،–—-]\s*\d{1,5}){0,25})\](?:\s*[–—-]\s*\[(\d{1,5})\])?/gu,
      )) {
        for (const segment of (m[2] ? m[1] + '-' + m[2] : m[1]).split(/[,،]/u)) {
          const [a, b] = segment.split(/[–—-]/u).map(Number);
          if (a < 1 || (b !== undefined && (b < a || b - a > 100))) {
            issue(
              'RANGE',
              where,
              'نطاق استشهاد غير محسوم',
              'تحقق من بداية النطاق ونهايته ومن الأرقام المفردة.',
            );
            continue;
          }
          for (let i = a; i <= (b ?? a); i++) record({ where, number: String(i) });
        }
      }
      continue;
    }
    for (const m of text.matchAll(/\(([^()]{1,320})\)/gu)) {
      for (const segment of m[1].split(/[;؛]/u)) {
        if (style === 'MLA') {
          const found = /^(.{1,80}?)\s+(\d{1,5}(?:[-–]\d{1,5})?)$/u.exec(segment.trim());
          if (
            found &&
            !date.test(found[2]) &&
            !/^(?:fig|table|page|pp?|الشكل|الجدول|ص)\.?$/iu.test(found[1])
          ) {
            const author = first(found[1]);
            if (author) record({ where, author });
          } else if (byName.has(key(segment))) record({ where, author: key(segment) });
          continue;
        }
        if (!authorDates.has(style)) continue;
        const found = date.exec(segment);
        if (!found) continue;
        const lead = segment.slice(0, found.index).trim();
        let author = first(lead);
        const narrative = !lead;
        if (narrative) {
          const tokens = key(text.slice(Math.max(0, m.index - 110), m.index)).split(' ');
          for (let n = Math.min(tokens.length, 6); n >= 1; n--) {
            const name = tokens.slice(-n).join(' ');
            if (byName.has(name)) {
              author = name;
              break;
            }
          }
        }
        if (!author || !/\p{L}/u.test(author) || author.length > 100) continue;
        if (!narrative && byName.has(author)) {
          const comma = /[,،]$/u.test(lead);
          if (style.startsWith('APA') !== comma)
            issue(
              'SEPARATOR',
              where,
              'فاصل المؤلف والسنة',
              style.startsWith('APA')
                ? 'افصل بين المؤلف والسنة بفاصلة داخل القوس.'
                : 'تحقق من حذف الفاصلة بين المؤلف والسنة في شيكاغو.',
            );
        }
        record({ where, author, year: found[1].toLowerCase() });
        // Multiple works by the same author can share a citation group.
        const additional = segment
          .slice(found.index + found[0].length)
          .split(/[,،]/u)
          .slice(1);
        for (const part of additional) {
          if (!/^(?:1[0-9]|20)\d{2}[a-z]?$/iu.test(part.trim())) break;
          record({ where, author, year: part.trim().toLowerCase() });
        }
      }
    }
  }
  return list;
}

export function auditReferences({ lines, notes = [], unread = 0, format }, style) {
  const ieee = style === 'IEEE',
    nb = noteStyles.has(style),
    apa = style === 'APA6' || style === 'APA7';
  if (!ieee && !nb && !authorDates.has(style) && style !== 'MLA') throw new Error('PROFILE');
  if (lines.length + notes.length > 40000) throw new Error('LIMIT');
  const findings = [],
    review = [],
    details = [];
  const recorded = new Set();
  function issue(code, location, title, fix, confirmed = false) {
    const k = code + '|' + location + '|' + fix;
    if (recorded.has(k)) return;
    if (recorded.size >= 2500) throw new Error('RESULT_LIMIT');
    recorded.add(k);
    (confirmed ? findings : review).push({ code, location, title, fix });
  }
  const rows = lines.map((r) => ({ ...r, text: normal(r.text) })).filter((r) => r.text);
  if (rows.some((r) => r.text.length > 16000)) throw new Error('LINE_LIMIT');
  const starts = rows.flatMap((r, i) => (heading.test(key(r.text)) ? [i] : []));
  const bilingual =
    starts.length > 1 &&
    starts.every((i) =>
      /^(?:قائمة )?(?:المراجع|المصادر)(?: و(?:المراجع|المصادر))?(?: العربية| الاجنبية)?$/u.test(
        key(rows[i].text),
      ),
    ) &&
    starts.some((i) => / (?:العربية|الاجنبية)$/u.test(key(rows[i].text)));
  const start = (bilingual ? starts[0] : starts.at(-1)) ?? -1;
  const region = [];
  let section = 0;
  if (start >= 0)
    for (const row of rows.slice(start + 1)) {
      if (end.test(row.text)) break;
      if (heading.test(key(row.text))) {
        section++;
        continue;
      }
      region.push({ ...row, section });
    }
  if (unread)
    issue(
      'UNREAD',
      'المستند',
      'استخراج جزئي',
      format === 'PDF'
        ? 'صفحات دون نص قابل للقراءة: ' + unread + '، قد تكون فارغة أو مصوّرة.'
        : 'تعذرت قراءة ' + unread + ' من الحواشي المرتبطة.',
    );
  if (starts.length > 1 && !bilingual)
    issue(
      'SECTIONS',
      'المستند',
      'أكثر من قائمة محتملة',
      'اقتصر الفحص على القائمة الأخيرة، وقد تتضمن الأجزاء السابقة قوائم أخرى.',
    );
  const refs = entries(region, format, style).map((e) => parseEntry(e, style));
  if (!refs.length)
    issue(
      'NO_LIST',
      'المستند',
      'لم تُحدّد قائمة قابلة للفحص',
      'تحقق من عنوان القائمة ومن وجود طبقة نصية. لم تصدر نتيجة مطابقة.',
    );
  const named = group(refs, (e) => e.author),
    numbered = group(refs, (e) => e.number);
  const seenDoi = new Map(),
    seenText = new Map();
  const order = new Intl.Collator('en', { sensitivity: 'base' });
  const location = (e) => 'مرجع ' + e.n + ' • ' + e.where;
  for (const [i, e] of refs.entries()) {
    const where = location(e),
      prev = refs[i - 1],
      body = e.body;
    const check = (code, title, fix, confirmed = false) =>
      issue(code, where, title, fix, confirmed);
    const identity = body.toLowerCase();
    if (seenText.has(identity) && identity.length >= 24)
      check(
        'DUPLICATE',
        'مدخل مكرر نصيًا',
        'طابق هذا المدخل مع المرجع ' + seenText.get(identity) + ' قبل دمجهما.',
        format === 'DOCX',
      );
    else seenText.set(identity, e.n);
    if (e.doi) {
      if (seenDoi.has(e.doi))
        check(
          'DOI_REPEAT',
          'معرّف DOI متكرر',
          'ورد المعرّف نفسه في المرجع ' + seenDoi.get(e.doi) + '، تحقق هل يمثلان العمل نفسه.',
        );
      else seenDoi.set(e.doi, e.n);
      if (style === 'APA7' && !/https:\/\/doi\.org\/10\./iu.test(body))
        check('DOI_FORMAT', 'صياغة DOI', 'اكتب المعرّف كرابط يبدأ بـ https://doi.org/ وفق APA 7.');
    } else if (/(?:\bdoi\s*[:：]|doi\.org\/)/iu.test(body))
      check('DOI', 'معرّف DOI غير مكتمل', 'تحقق من بادئة المعرّف 10. والجزء بعد الشرطة المائلة.');
    if (ieee) {
      if (!e.number)
        check(
          'NUMBER',
          'رقم غير مقروء',
          'تحقق من ظهور رقم بين معقوفين. قد تكون الأرقام مولّدة آليًا في Word.',
        );
      else if (numbered.get(e.number).length > 1)
        check(
          'REPEATED_NUMBER',
          'رقم مكرر',
          'ميّز كل عمل برقم فريد ثم حدّث استشهاداته.',
          format === 'DOCX',
        );
      else if (Number(e.number) !== e.n)
        check('SEQUENCE', 'ترتيب المراجع', 'تحقق من تسلسل الترقيم من [1] حسب أول ورود في المتن.');
    } else if (e.number)
      check(
        'UNEXPECTED_NUMBER',
        'ترقيم غير متوقع',
        'تحقق من اشتراط القسم ترقيم هذا النوع من المراجع.',
      );
    if (!e.year)
      check(
        'DATE',
        'تاريخ غير مقروء',
        'تحقق من سنة النشر أو صيغة المصدر بلا تاريخ في الدليل المختار.',
      );
    if (authorDates.has(style) && e.when) {
      if (!e.author)
        check('AUTHOR', 'مؤلف غير محدد', 'تحقق من موضع اسم المؤلف أو العنوان البديل قبل السنة.');
      if (apa && !apaDate.test(body))
        check('APA_DATE', 'صياغة التاريخ', 'ضع تاريخ النشر بين قوسين بعد المؤلف.');
      if (!apa && apaDate.test(body))
        check(
          'CHICAGO_DATE',
          'موضع السنة',
          'في نظام المؤلف والسنة تأكد من ورود السنة بعد المؤلف دون أقواس.',
        );
      const after = body
        .slice(e.when.index + e.when[0].length)
        .replace(/(?:https?:\/\/|doi:).*$/iu, '');
      if (!/\p{L}/u.test(after))
        check('TITLE', 'العنوان غير ظاهر', 'تحقق من عنوان العمل وبيانات النشر بعد التاريخ.');
      if (apa) {
        const prefix = body.slice(0, e.when.index);
        const authors = prefix.match(/[\p{L}’-]+[,،]\s*\p{L}\./gu)?.length ?? 0;
        if (authors > (style === 'APA7' ? 20 : 7) && !/(?:…|\. *\. *\.)/u.test(prefix))
          check(
            'AUTHORS',
            'عدد المؤلفين',
            style === 'APA7'
              ? 'لأكثر من 20 مؤلفًا اذكر أول 19 ثم علامة الحذف ثم الأخير.'
              : 'لأكثر من 7 مؤلفين اذكر أول 6 ثم علامة الحذف ثم الأخير.',
          );
      }
    } else if (body.replace(/https?:\/\/\S+/gu, '').split(/\s+/u).length < 4)
      check('ELEMENTS', 'بيانات محدودة', 'تحقق من المؤلف أو العنوان ومصدر النشر.');
    if (apa && e.when && apaDate.test(body)) {
      const tail = body.slice(e.when.index + e.when[0].length).trim();
      if (tail && !/^[.۔]/u.test(tail))
        check(
          'APA_PERIOD',
          'الفاصل بعد التاريخ',
          'تحقق من وجود نقطة بعد قوس التاريخ وقبل العنوان.',
        );
      if (/\b(?:et al\.|and others)\s*\(/iu.test(body))
        check(
          'APA_OTHERS',
          'اختصار المؤلفين',
          'راجع عدد المؤلفين وأسماءهم في المدخل الكامل. لا تنقل اختصار الاستشهاد إلى قائمة المراجع.',
        );
      const fields = tail
        .replace(/(?:https?:\/\/|doi:).*$/iu, '')
        .replace(/^[.۔]\s*/u, '')
        .split(/[.?!؟۔]\s+/u);
      if (fields.length === 1 && !/https?:\/\//iu.test(body))
        check(
          'APA_SOURCE',
          'المصدر غير واضح',
          'تحقق من الفصل بين عنوان العمل واسم الناشر أو اسم الدورية.',
        );
    }
    if ((style === 'MLA' || nb) && e.year && e.when.index < 2)
      check(
        'LEAD',
        'بداية المدخل',
        'تحقق من المؤلف أو العنوان في بداية المدخل. لا يُستخدم التاريخ وحده مفتاحًا هنا.',
      );
    if (
      !ieee &&
      prev &&
      prev.section === e.section &&
      surname.test(prev.body) &&
      surname.test(body) &&
      /^[a-z-]+$/iu.test(e.author) &&
      /^[a-z-]+$/iu.test(prev.author) &&
      order.compare(prev.author, e.author) > 0
    )
      check(
        'ORDER',
        'الترتيب الهجائي',
        'تحقق من ترتيب هذا المرجع بالنسبة إلى المرجع السابق بحسب اسم العائلة.',
      );
  }
  const mentions = refs.length ? citations(rows.slice(0, start), style, named, issue) : [];
  const linked = new Map();
  let matches = 0;
  const link = (entry, where) => {
    matches++;
    if (!linked.has(entry.n)) linked.set(entry.n, []);
    linked.get(entry.n).push(where);
  };
  if (nb && refs.length) {
    if (format === 'PDF' || !notes.length)
      issue(
        'NOTES',
        'المستند',
        'الحواشي غير قابلة للربط',
        'يتطلب هذا الفحص حواشي Word أصلية مرتبطة بالمتن. لم يُفترض تطابق الحواشي.',
      );
    for (const note of notes) {
      const tokens = key(normal(note.text.slice(0, 200)))
        .split(' ')
        .slice(0, 7);
      const candidates = new Set();
      for (let i = 0; i < tokens.length; i++)
        for (let j = i + 1; j <= tokens.length; j++) {
          const hit = named.get(tokens.slice(i, j).join(' '));
          if (hit) for (const entry of hit.slice(0, 2)) candidates.add(entry);
        }
      if (candidates.size === 1) link([...candidates][0], note.where);
      else
        issue(
          'NOTE_LINK',
          note.where,
          'حاشية غير محسومة',
          'تحقق من اسم المؤلف والعنوان المختصر وارتباطهما بالمدخل المقصود.',
        );
    }
  }
  const sequence = new Set();
  for (const c of mentions) {
    if (ieee && !sequence.has(c.number)) {
      sequence.add(c.number);
      if (Number(c.number) !== sequence.size)
        issue(
          'FIRST_USE',
          c.where,
          'ترتيب أول استشهاد',
          'راجع ترتيب أول ظهور للرقم [' + c.number + '] في المتن.',
        );
    }
    const candidates = (ieee ? numbered.get(c.number) : named.get(c.author)) ?? [];
    const selected = c.year ? candidates.filter((e) => e.year === c.year) : candidates;
    if (selected.length === 1) link(selected[0], c.where);
    else if (selected.length > 1)
      issue(
        'AMBIGUOUS',
        c.where,
        'أكثر من مرجع محتمل',
        'ميّز الأعمال المتشابهة بالعنوان أو بلاحقة السنة حسب النمط.',
      );
    else if (candidates.length && c.year)
      issue(
        'YEAR',
        c.where,
        'السنة لا تتطابق',
        'قارن سنة الاستشهاد ' +
          c.year +
          ' بما ورد في القائمة ' +
          candidates
            .slice(0, 3)
            .map((e) => ' (مرجع ' + e.n + '، ' + (e.year ?? 'سنة غير مقروءة') + ')')
            .join('، ') +
          ' وتحقق من لاحقة السنة.',
      );
    else
      issue(
        'UNMATCHED',
        c.where,
        'استشهاد دون تطابق',
        ieee
          ? 'تحقق من وجود المرجع [' + c.number + '] في القائمة.'
          : 'تحقق من وجود العمل في القائمة ومن تطابق كتابة اسم المؤلف.',
      );
  }
  if (refs.length && !nb && !mentions.length)
    issue(
      'NO_CITATIONS',
      'المتن',
      'لم تُقرأ استشهادات قابلة للربط',
      'قد يختلف نمط الاستشهاد أو تكون الطبقة النصية ناقصة. لا يمكن تأكيد المطابقة.',
    );
  for (const e of refs) {
    const links = linked.get(e.n) ?? [];
    if (!links.length && !nb && mentions.length)
      issue(
        'UNLINKED',
        location(e),
        'مرجع دون استشهاد مقروء',
        'راجع موضع الاستشهاد أو اختلاف كتابة الاسم. لا تحذف المرجع اعتمادًا على هذا الفحص.',
      );
    details.push({
      location: location(e),
      title: e.year ? 'سنة ' + e.year : 'سنة غير محددة',
      fix: links.length
        ? 'روابط محتملة ' +
          links.length +
          ' • ' +
          [...new Set(links)].slice(0, 4).join('، ') +
          (new Set(links).size > 4 ? ' وغيرها' : '')
        : 'لم يثبت ارتباط بنص مقروء.',
    });
  }
  return {
    style,
    format,
    findings,
    review,
    details,
    entries: refs.length,
    coverage: {
      dois: refs.filter((e) => e.doi).length,
      dated: refs.filter((e) => e.year && e.author).length,
      names: refs.filter((e) => e.author && surname.test(e.body)).length,
      complete: refs.filter(
        (e) => e.when && e.author && /\p{L}/u.test(e.body.slice(e.when.index + e.when[0].length)),
      ).length,
      sortedPairs: refs.filter(
        (e, i) =>
          i &&
          e.section === refs[i - 1].section &&
          surname.test(e.body) &&
          surname.test(refs[i - 1].body) &&
          /^[a-z-]+$/iu.test(e.author) &&
          /^[a-z-]+$/iu.test(refs[i - 1].author),
      ).length,
    },
    linked: linked.size,
    matches,
    checked: nb ? notes.length : mentions.length,
  };
}
