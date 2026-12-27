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
      const wrap =
        format === 'PDF' &&
        /(?:\b10\.\d{4,9}\/[^\s<>"]*[-/._]|\bdoi\.org\/)$/iu.test(prev.text) &&
        /^[a-z0-9][^\s<>"]*$/iu.test(item.text);
      prev.text += (wrap ? '' : ' ') + item.text;
      prev.last = item;
      if (prev.text.length > 5000) throw new Error('ENTRY_SIZE');
    } else {
      if (out.length >= 1500) throw new Error('ENTRY_LIMIT');
      out.push({ ...item, last: item, n: out.length + 1 });
    }
  }
  return out;
}
function parseEntry(item, style) {
  const number = marker.exec(item.text)?.[1];
  const text = item.text.replace(marker, '');
  const year = (style.startsWith('APA') ? apaDate.exec(text) : null) ?? date.exec(text);
  const prefix = text.slice(0, year?.index ?? text.length).trim();
  const groupAuthor =
    style.startsWith('APA') && !!year && /^[\p{L}][\p{L}\p{M}\d &’'()-]{1,130}\.$/u.test(prefix);
  const author = groupAuthor ? key(prefix) : first(prefix.replace(/(\p{L})-\s+(?=\p{L})/gu, '$1-'));
  const readableName = groupAuthor || surname.test(text);
  const sortKey =
    readableName && /^[\p{Script=Latin}\p{M} -]+$/u.test(author)
      ? author.replace(/[ -]/gu, '')
      : null;
  const doi = /\b10\.\d{4,9}\/[^\s<>"]+/iu
    .exec(text)?.[0]
    .replace(/[.,;،]+$/u, '')
    .toLowerCase();
  return {
    ...item,
    number,
    author,
    titleWords: year
      ? terms(
          text
            .slice(year.index + year[0].length)
            .replace(/^[.۔\s]+/u, '')
            .split(/[.!?؟۔](?:\s|$)|https?:/iu, 1)[0]
            .slice(0, 320),
        )
      : [],
    readableName,
    sortKey,
    year: year?.[1].toLowerCase(),
    when: year,
    doi,
    body: text,
  };
}

// Reassemble physical PDF lines, retaining the first location. Never cross
// table cells, confirmed paragraph boundaries or unbounded text blocks.
function citationRows(rows) {
  const out = [];
  for (const row of rows) {
    if (/^\d{1,5}$/u.test(row.text) && (!row.paragraph || row.y < 70)) continue;
    const previous = out.at(-1);
    const same = previous && previous.page === row.page;
    const tagged = same && row.paragraph && previous.paragraph;
    const inCell = !!(previous?.cell || row.cell);
    const sameCell =
      same && row.cell && previous.cell && row.cellId && row.cellId === previous.cellId;
    const open =
      previous &&
      (previous.text.match(/\(/gu)?.length ?? 0) > (previous.text.match(/\)/gu)?.length ?? 0);
    if (
      previous &&
      (!inCell || (sameCell && (tagged || open))) &&
      previous.text.length + row.text.length < 4096 &&
      (tagged
        ? row.paragraph === previous.paragraph
        : open && (same || row.page === previous.page + 1))
    ) {
      const hyphenated = /\p{L}-$/u.test(previous.text) && /^\p{L}/u.test(row.text);
      previous.text += (hyphenated ? '' : ' ') + row.text;
    } else out.push({ ...row });
  }
  return out;
}
// A title phrase is only a suggestion. No similarity score can override
// an ambiguous author/year key or create a citation in the bibliography.
const skipTerms = new Set(
  'and the that this from with using into these their under over were have than through بين على إلى الى هذه هذا التي عن من في'.split(
    ' ',
  ),
);
function terms(text) {
  return key(text)
    .split(/[ -]+/u)
    .filter((t) => t.length >= 3 && !skipTerms.has(t));
}
function suggestEntry(context, candidates) {
  if (!context || candidates.length < 2 || candidates.length > 10) return null;
  const words = terms(context);
  const pairs = new Set(words.slice(1).map((word, i) => words[i] + ' ' + word));
  const possible = candidates.filter((e) =>
    e.titleWords.some((w, i, all) => i > 0 && pairs.has(all[i - 1] + ' ' + w)),
  );
  return possible.length === 1 ? possible[0].n : null;
}

// Keep the original offset of a narrative date inside an aside. A non-date
// parenthesis can be part of an organization name and stays with its group.
function* citationSegments(group, style) {
  for (const part of group[1].matchAll(/[^;؛]+/gu)) {
    let nested = false;
    if (authorDates.has(style)) {
      for (const inner of part[0].matchAll(/\(([^()]{1,60})\)/gu)) {
        const value = inner[1].trim();
        if (date.exec(value)?.index !== 0) continue;
        nested = true;
        yield { segment: value, index: group.index + 1 + part.index + inner.index };
      }
    }
    if (!nested) yield { segment: part[0], index: group.index };
  }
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
    for (const m of text.matchAll(/\(((?:[^()]|\([^()]{1,60}\)){1,480})\)/gu)) {
      const context = text
        .slice(Math.max(0, m.index - 320), m.index)
        .split(/(?:[!?؟۔]|\.(?=\s+\p{Lu}))\s+/u)
        .at(-1);
      for (const { segment, index } of citationSegments(m, style)) {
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
        if (/[/÷=×+]\s*$/u.test(lead)) continue;
        let author = byName.has(key(lead)) ? key(lead) : first(lead);
        const narrative = !lead;
        if (narrative) {
          const before = text.slice(Math.max(0, index - 110), index).trim();
          const tokens = before.split(/\s+/u);
          for (let n = Math.min(tokens.length, 6); n >= 1; n--) {
            const phrase = tokens.slice(-n).join(' ');
            const candidate = key(phrase);
            if (byName.has(candidate) && !/[;؛,،]/u.test(phrase)) {
              author = candidate;
              break;
            }
          }
        }
        if (!author || !/\p{L}/u.test(author) || author.length > 100) continue;
        if (!narrative && byName.has(author)) {
          const comma = /[,،]$/u.test(lead);
          if (comma)
            issue(
              'SEPARATOR',
              where,
              'فاصل المؤلف والسنة',
              'تحقق من حذف الفاصلة بين المؤلف والسنة في شيكاغو.',
            );
        }
        record({ where, author, context, year: found[1].toLowerCase() });
        // Multiple works by the same author can share a citation group.
        const additional = segment
          .slice(found.index + found[0].length)
          .split(/[,،]/u)
          .slice(1);
        for (const part of additional) {
          const token = part.trim().toLowerCase();
          const extra =
            /^\d{4}[a-z]$/iu.test(found[1]) && /^[a-z]$/u.test(token)
              ? found[1].slice(0, 4) + token
              : token;
          if (!/^(?:1[0-9]|20)\d{2}[a-z]?$/iu.test(extra)) break;
          record({ where, author, context, year: extra });
        }
      }
    }
  }
  return list;
}

// PDF has no Word footnote relationship. Measure only visible, unambiguous
// pairs on the same page. Never export source text or infer an uncertain link.
function chicagoPdf(rows, refs) {
  const calls = [],
    notes = [];
  for (const row of rows) {
    if (row.cell || !row.page || !Number.isFinite(row.y)) continue;
    const note = /^(?:([1-9]\d{0,3})[.)]|\(([1-9]\d{0,3})\))\s+(.+)$/u.exec(row.text);
    if (note && row.y < 265 && row.height > 0 && row.height <= 12.4) {
      notes.push({ number: Number(note[1] || note[2]), page: row.page, text: note[3] });
    } else if (/\p{L}/u.test(row.text)) {
      for (const m of row.text.matchAll(/(?:\[([1-9]\d{0,3})\]|\(([1-9]\d{0,2})\))/gu)) {
        calls.push({ page: row.page, number: Number(m[1] || m[2]) });
        if (calls.length > 4000) return null;
      }
    }
  }
  if (!notes.length || !refs.length || notes.length > 4000 || calls.length !== notes.length)
    return null;
  const ordered = notes.every(
    (n, i) => n.page === calls[i].page && n.number === calls[i].number && n.number === i + 1,
  );
  // Index surname + title once. Ties, wrapped/unsupported formats and
  // abbreviated titles that cannot be matched exactly stay under review.
  const index = new Map();
  const collate = new Intl.Collator('ar', { sensitivity: 'base' });
  let articles = 0,
    articleFields = true,
    sorted = true;
  for (const [i, r] of refs.entries()) {
    const fields = /^([^,،]{2,90})[,،]\s*([^.]{1,90})\.\s+(.{2,260}?)\.[”"»]?\s+(.+)$/u.exec(
      r.body,
    );
    if (!fields || !r.year || !r.readableName) return null;
    const [, family, given, title, publication] = fields;
    const identifier = key(family) + '|' + key(title);
    if (index.has(identifier)) return null;
    if (i && collate.compare(refs[i - 1].author, r.author) > 0) sorted = false;
    const article = /[“"«]|\bno\.|العدد|مجلة/u.test(title + ' ' + publication);
    if (article) {
      articles++;
      articleFields &&=
        /\p{L}.+\d+[,،]?\s*(?:no\.|العدد)\s*\d+\s*\(\d{4}\)\s*:\s*\d+[-–]\d+/iu.test(publication) &&
        (!/doi/i.test(publication) || !!r.doi);
    } else if (!/\p{L}.*[,،]\s*\d{4}\.?$/u.test(publication)) return null;
    index.set(identifier, {
      r,
      author: key(given + ' ' + family),
      article,
      publication: key(article ? publication.split('(')[0] : publication.split(/[,،]/u)[0]),
    });
  }
  const seen = new Set();
  let full = 0,
    short = 0;
  for (const n of notes) {
    const f =
      /^([^,،]{2,100})[,،]\s*(.{2,260}?)\s+\(([^()]{2,240})\)[,،]\s*(?:ص\.?\s*)?\d+(?:[-–]\d+)?\.?$/u.exec(
        n.text,
      );
    const article =
      /^([^,،]{2,100})[,،]\s*[“"«]([^”"»]{2,260})[”"»][,،]?\s+([^()]{2,200})\((\d{4})\)\s*:\s*(\d+)(?:[-–]\d+)?\.?$/u.exec(
        n.text,
      );
    const s = /^([^,،]{2,100})[,،]\s*([^,،]{2,260})[,،]\s*(?:ص\.?\s*)?\d+(?:[-–]\d+)?\.?$/u.exec(
      n.text,
    );
    if (article) {
      const author = key(article[1]);
      const hit = index.get(author.split(' ').at(-1) + '|' + key(article[2]));
      if (
        !hit?.article ||
        hit.author !== author ||
        key(article[3]) !== hit.publication ||
        article[4] !== hit.r.year
      )
        return null;
      if (seen.has(hit.r.n)) return null;
      seen.add(hit.r.n);
      full++;
    } else if (f) {
      const author = key(f[1]);
      const hit = index.get(author.split(' ').at(-1) + '|' + key(f[2]));
      if (
        !hit ||
        hit.author !== author ||
        !hit.publication ||
        hit.article ||
        seen.has(hit.r.n) ||
        key(f[3]) !== hit.publication + ' ' + hit.r.year ||
        date.exec(f[3])?.[1] !== hit.r.year
      )
        return null;
      seen.add(hit.r.n);
      full++;
    } else if (s) {
      const hit = index.get(key(s[1]) + '|' + key(s[2]));
      if (!hit || !seen.has(hit.r.n)) return null;
      short++;
    } else return null;
  }
  return {
    NOTES: ordered || null,
    FULL: full > 0 || null,
    SHORT: short ? true : 'na',
    BIB: ordered && sorted && seen.size === refs.length ? true : null,
    ARTICLE: articles ? articleFields || null : 'na',
  };
}

export function auditReferences(
  { lines, notes = [], unread = 0, format },
  style,
  measureNotes = false,
) {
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
  const starts = rows.flatMap((r, i) => (!r.cell && heading.test(key(r.text)) ? [i] : []));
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
      if (!row.cell && heading.test(key(row.text))) {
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
  const numbered = group(refs, (e) => e.number);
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
      prev.sortKey &&
      e.sortKey &&
      order.compare(prev.sortKey, e.sortKey) > 0
    )
      check(
        'ORDER',
        'الترتيب الهجائي',
        'تحقق من ترتيب هذا المرجع بالنسبة إلى المرجع السابق بحسب اسم العائلة.',
      );
  }
  const chicago =
    measureNotes && format === 'PDF' && style === 'CHICAGO18NB' && !unread && starts.length === 1
      ? chicagoPdf(rows.slice(0, start), refs)
      : null;
  const bibliography = {
    style,
    format,
    findings,
    review,
    entries: refs.length,
    coverage: {
      ...(chicago ? { chicago } : {}),
      ...(format === 'PDF'
        ? {
            gaps: refs.flatMap((e, i) => {
              const prev = refs[i - 1]?.last;
              if (
                !prev ||
                prev.section !== e.section ||
                !e.page ||
                e.page !== prev.page ||
                !(e.height > 0) ||
                !(prev.y > e.y)
              )
                return [];
              return [{ page: e.page, gap: prev.y - e.y, size: e.height }];
            }),
          }
        : {}),
      dois: refs.filter((e) => e.doi).length,
      dated: refs.filter((e) => e.year && e.author).length,
      names: refs.filter((e) => e.author && e.readableName).length,
      complete: refs.filter(
        (e) => e.when && e.author && /\p{L}/u.test(e.body.slice(e.when.index + e.when[0].length)),
      ).length,
      sortedPairs: refs.filter(
        (e, i) => i && e.section === refs[i - 1].section && e.sortKey && refs[i - 1].sortKey,
      ).length,
    },
  };
  // APA audits end at the bibliography. Other profiles keep their own citation checks.
  if (apa) return bibliography;
  const named = group(refs, (e) => e.author);
  const mentions = refs.length
    ? citations(
        format === 'PDF' ? citationRows(rows.slice(0, start)) : rows.slice(0, start),
        style,
        named,
        issue,
      )
    : [];
  const linked = new Map();
  let matches = 0;
  const ambiguous = new Set(),
    conflicts = new Map(),
    occurrence = new Map();
  const link = (entry, where) => {
    matches++;
    if (!linked.has(entry.n)) linked.set(entry.n, []);
    linked.get(entry.n).push(where);
  };
  if (nb && refs.length) {
    if ((!chicago?.NOTES || !chicago.BIB) && (format === 'PDF' || !notes.length))
      issue(
        'NOTES',
        'المستند',
        'الحواشي غير قابلة للربط',
        measureNotes
          ? 'راجع ترقيم الحواشي وربطها بالمتن والمراجع لعدم كفاية الأدلة المقروءة.'
          : 'يتطلب هذا الفحص حواشي Word أصلية مرتبطة بالمتن. لم يُفترض تطابق الحواشي.',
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
    else if (selected.length > 1) {
      for (const e of selected) ambiguous.add(e.n);
      const ids = selected.map((e) => e.n).slice(0, 10);
      const k = selected.map((e) => e.n).join(',');
      if (!conflicts.has(k)) conflicts.set(k, { ids, pages: new Set(), count: 0, hints: [] });
      const group = conflicts.get(k);
      group.count++;
      const position = /^صفحة (\d+)$/u.exec(c.where);
      if (position) {
        const page = +position[1];
        group.pages.add(page);
        const key = page + '|' + k;
        const index = (occurrence.get(key) ?? 0) + 1;
        occurrence.set(key, index);
        const entry = suggestEntry(c.context, selected);
        if (entry && group.hints.length < 30) group.hints.push({ page, index, entry });
      }
      issue(
        'AMBIGUOUS',
        c.where,
        'أكثر من مرجع محتمل',
        'ميّز المؤلفين المتشابهين بالأحرف الأولى أو أسماء المشاركين. استخدم لاحقة السنة عند تطابق المؤلفين والسنة.',
      );
    } else if (candidates.length && c.year)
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
    if (!links.length && !ambiguous.has(e.n) && !nb && mentions.length)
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
        : ambiguous.has(e.n)
          ? 'الإحالة تحتمل أكثر من مدخل.'
          : 'لم يثبت ارتباط بنص مقروء.',
    });
  }
  const citedAuthors = new Set(mentions.map((c) => c.author).filter(Boolean));
  const missing = refs.filter((e) => !linked.has(e.n) && !ambiguous.has(e.n));
  return {
    ...bibliography,
    details,
    ambiguousEntries: refs.filter((e) => !linked.has(e.n) && ambiguous.has(e.n)).map((e) => e.n),
    unresolvedEntries: missing.map((e) => e.n),
    relatedEntries: missing.filter((e) => citedAuthors.has(e.author)).map((e) => e.n),
    ambiguities: Array.from(conflicts.values(), (v) => ({
      ids: v.ids,
      pages: [...v.pages],
      count: v.count,
      hints: v.hints,
    })),
    linked: linked.size,
    matches,
    checked: nb ? notes.length : mentions.length,
  };
}
