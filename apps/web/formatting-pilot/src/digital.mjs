import { sectionEvidence } from './edition-audit.mjs';

import { guidePage, captionSide } from './guide.mjs';
import { captionParts } from './pdf-structure.mjs';
// Page-local observations only. No PDF text, names, or image buffers reach
// the saved report or the in-tab handoff. Units are PDF points.
const near = (value, target, tolerance = 0.35) => Math.abs(value - target) <= tolerance;
const arabic = /[ء-ي]{2}/u;
const english = /[a-z]{2}/i;
const normalize = (s) => s.replace(/\s+/g, ' ').trim();
const sizeOf = (r) => r.size;
const date = /(?:19|20)\d{2}/;
const month =
  /(?:january|february|march|april|may|june|july|august|september|october|november|december|يناير|فبراير|مارس|أبريل|مايو|يونيو|يوليو|أغسطس|سبتمبر|أكتوبر|نوفمبر|ديسمبر|كانون|تشرين|شباط|آذار|نيسان|أيار|حزيران|تموز|آب|أيلول)/i;
function describeFont(page, key, settings) {
  try {
    if (!key || !page?.commonObjs?.has(key)) return {};
    const font = page.commonObjs.get(key);
    const name = (font?.name || '').replace(/^[A-Z]{6}\+/, '').replace(/[\s_-]/g, '');
    if (!name || /^(sansserif|serif|monospace|unknown)$/i.test(name)) return {};
    return {
      family: settings.fonts.EN.test(name) ? 'EN' : settings.fonts.AR.test(name) ? 'AR' : 'other',
      italic: !!font.italic || /italic|oblique|slanted/i.test(name),
      bold: !!font.bold || /bold|black|,bd/i.test(name),
    };
  } catch {
    return {};
  }
}
// PDF.js may split an Arabic word into a separate run for every glyph.
// Rejoin adjacent runs in reading order, keeping font changes intact.
function logicalLine(parts, fonts, page, rtl, typography, settings) {
  const result = [];
  let prev;
  for (const part of rtl ? [...parts].reverse() : parts) {
    if (typography && !fonts.has(part.fontName))
      fonts.set(part.fontName, describeFont(page, part.fontName, settings));
    const italic = part.slanted || fonts.get(part.fontName)?.italic;
    const gap = prev ? (rtl ? prev.x - part.x - part.w : part.x - prev.x - prev.w) : Infinity;
    const token =
      rtl && part.s.length === 1
        ? ({ '[': ']', ']': '[', '(': ')', ')': '(' }[part.s] ?? part.s)
        : part.s;
    if (prev && gap < Math.max(1, part.size * 0.12) && result.at(-1).italic === italic) {
      result.at(-1).s += token;
    } else result.push({ s: token, italic });
    prev = part;
  }
  return result;
}

function linesOf(items, page, typography, edition, settings) {
  const groups = [];
  const fonts = new Map();
  for (const item of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    let line = groups.at(-1);
    if (!line || Math.abs(line.y - item.y) > 2) {
      line = { y: item.y, parts: [] };
      groups.push(line);
    }
    line.parts.push(item);
  }
  return groups.map(({ y, parts }) => {
    parts.sort((a, b) => a.x - b.x);
    const first = parts[0];
    const main = parts.reduce((a, b) => (b.w > a.w ? b : a));
    const x = first.x,
      right = Math.max(...parts.map((t) => t.x + t.w));
    const runs = parts.filter((r) => r.s.length > 1);
    if (!fonts.has(main.fontName))
      fonts.set(main.fontName, describeFont(page, main.fontName, settings));
    const text = normalize(parts.map((r) => r.s).join(' '));
    const rtl = /[ء-ي]/u.test(text) && !english.test(text);
    const logical =
      edition && (typography || rtl)
        ? logicalLine(parts, fonts, page, rtl, typography, settings)
        : undefined;
    return {
      y,
      x,
      reading: logical?.map((t) => t.s).join(' '),
      parts: typography ? logical : undefined,
      ...main.semantics,
      cell: parts.some((t) => t.semantics?.cell),
      list: parts.some((t) => t.semantics?.list),
      caption: parts.some((t) => t.semantics?.caption),
      quoted: parts.some((t) => t.semantics?.quoted),
      right,
      center: (x + right) / 2,
      width: right - x,
      text,
      size: main.size,
      ...fonts.get(main.fontName),
      columns:
        runs.length > 1 && runs.some((r, i) => i > 0 && r.x - runs[i - 1].x - runs[i - 1].w > 14),
      cellSizes: runs.filter((r) => /[a-zء-ي0-9]/i.test(r.s)).map(sizeOf),
    };
  });
}
const metric = (r) => ({
  size: r.size,
  family: r.family,
  bold: r.bold,
  x: r.x,
  right: r.right,
  center: r.center,
  y: r.y,
});
export function observePage(items, view, summary, page, raw, code, ink, typography, settings) {
  const { width, height } = view;
  const lines = linesOf(items, page, typography, code, settings).filter(
    (r) => r.y < height - 55 || r.text !== summary.letter,
  );
  typography?.page(lines, summary);
  const first = lines[0]?.text || '';
  const str = lines.map((r) => r.text).join(' ');
  const result = {
    edition: code ? sectionEvidence(lines, raw ?? [], summary) : undefined,
    guide: code ? guidePage(lines, summary, height, code, ink, settings) : undefined,
    width,
    height,
    readable: str.length > 1,
    headings: [],
    captions: [],
    equations: [],
    cells: [],
    prose: [],
    blocks: [],
    refs: [],
    abstract: summary.abstractLanguage,
    dedication: /^(?:dedication|الإهداء|الاهداء|إهداء)\s*[:.]?$/i.test(first),
    thanks: /^(?:acknowledge?ments?|الشكر والتقدير|شكر وتقدير|الشكر)\s*[:.]?$/i.test(first),
    abbreviations:
      /^(?:list of abbreviations|abbreviations|(?:قائمة|فهرس) (?:الاختصارات|المختصرات))/i.test(
        first,
      ),
    approval:
      /^(?:approval(?: sheet| page| of the thesis)?|examination committee|قرار لجنة(?: المناقشة| الحكم)?|صفحة الحكم|(?:صفحة )?نتيجة الحكم(?: على .{1,100})?|الحكم على (?:الرسالة|الأطروحة))\s*[:.]?$/iu.test(
        first,
      ),
    declaration:
      /^(?:declaration(?: of originality)?|(?:ال)?[إا]قرار(?: (?:الباحث|الطالب|بالأصالة))?)\s*[:.]?$/iu.test(
        first,
      ),
    mathApproval:
      /^(?:approval(?:\s+(?:page|sheet|of the thesis))?|examination committee|قرار لجنة(?: المناقشة| الحكم)?|صفحة الحكم|الحكم(?: على (?:الرسالة|الأطروحة))?)\s*[:.]?$/iu.test(
        first,
      ),
    mathDeclaration:
      /^(?:declaration(?: of originality)?|(?:ال)?[إا]قرار(?: (?:الباحث|الطالب|بالأصالة))?)\s*[:.]?$/iu.test(
        first,
      ),
    epigraph: /^(?:epigraph|اقتباس|الاستهلال|﴿)/i.test(first),
    referenceTitle:
      !lines[0]?.cell &&
      /^(?:references|bibliography|(?:قائمة )?(?:المراجع|المصادر)(?: والمراجع)?)\s*[:.]?$/iu.test(
        first,
      ),
    appendixTitle: /^(?:appendix|appendices|الملاحق|ملحق)/i.test(first),
    verses: 0,
    unvocalized: 0,
    quotations: 0,
    locators: 0,
    footnotes: 0,
    noteNumbers: [],
    special: 0,
    translations: 0,
    undatedTranslation: 0,
    undatedContact: 0,
    missingVerseSource: 0,
    shortNoteFirst: false,
    shortNotes: 0,
    notesWithoutLocator: 0,
    citationsMissingSource: 0,
    referenceKeys: [],
  };
  if (summary.page === 1) {
    // A bold author name can lie inside the title band. End that band at
    // the byline instead of counting a correctly sized name as a bad title.
    const byline = lines.find((r) =>
      /^(?:by|prepared by|submitted by|الباحث|إعداد|اعداد)(?:$|[. :])/i.test(r.text),
    );
    const title = lines.filter(
      (r) =>
        r.y > height * 0.15 &&
        r.y < Math.min(height * 0.62, byline?.y ?? Infinity) &&
        r.size >= Math.min(settings.arabicTitle, settings.englishTitle) - settings.tolerance &&
        r.text.length >= 6 &&
        !/university|faculty|graduate|الجامعة|الدراسات|كلية|supervis|إشراف|إعداد/i.test(r.text),
    );
    const at = lines.findIndex((r) =>
      /^(by|prepared by|submitted by|الباحث|إعداد(?: الباحث| الطالب)?)\s*[:.]?$/i.test(r.text),
    );
    const by =
      at >= 0
        ? lines[at + 1]
        : lines.find((r) =>
            /^(?:prepared by|submitted by|إعداد الباحث|إعداد الطالب)\s*:?\s+.{3}/i.test(r.text),
          );
    const when = lines.find((r) => date.test(r.text) && month.test(r.text));
    result.cover = {
      university: settings.university.test(str),
      faculty: /faculty|college|كلية/i.test(str),
      graduate: /graduate (affairs|studies)|postgraduate|الدراسات العليا/i.test(str),
      phd: /doctor of philosophy|doctorate|doctoral|ph\.?\s*d\.?\b|دكتوراه/i.test(str),
      master: /\bmaster(?:[’']?s)?\b|ماجستير/i.test(str),
      supervised: /(?:supervis(?:ed|ion|or)|إشراف|اشراف|المشرف)/i.test(str),
      author: by && /[a-zء-ي]{2}/i.test(by.text) ? metric(by) : null,
      en: title.filter((r) => english.test(r.text) && !arabic.test(r.text)).map(metric),
      ar: title.filter((r) => arabic.test(r.text)).map(metric),
      when: when ? metric(when) : null,
    };
  }
  if (!summary.index) {
    const chapter =
      /^(chapter\s+(?:\d+|[ivx]+|one|two|three|four|five|six|seven|eight|nine|ten)|الفصل\s+\S+)(?:\s*[:.–—-]\s*.*)?$/iu;
    const firstLine = lines[0];
    const isTitle =
      !firstLine?.cell &&
      (chapter.test(first) ||
        (firstLine?.heading === 'H1' && /^(?:chapter |الفصل )/iu.test(first)));
    result.chapter = isTitle ? metric(firstLine) : null;
    // A short Arabic chapter divider uses the approved 16 pt title,
    // below the general large-type separator threshold.
    if (
      isTitle &&
      /^الفصل\s/u.test(first) &&
      !summary.letter &&
      lines.length <= 2 &&
      lines.every(
        (r) =>
          near(r.size, settings.chapter, settings.tolerance) &&
          r.bold &&
          near(r.center, width / 2 + settings.chapterOffset, settings.alignmentTolerance) &&
          r.text.length < 120,
      )
    )
      result.arabicDivider = true;
    result.chapterLabel = isTitle
      ? chapter.exec(first)?.[1].toLowerCase().replace(/\s+/gu, ' ')
      : null;
    const seenParagraphs = new Set();
    let noteParagraph = null,
      lastTableRow = -Infinity;
    let tableTop = -1,
      block = null;
    for (const [lineIndex, r] of lines.entries()) {
      const s = r.text;
      if (r.cell) {
        result.cells.push(...r.cellSizes);
        lastTableRow = r.y;
        block = null;
        continue;
      }
      const firstInParagraph = r.paragraph && !seenParagraphs.has(r.paragraph);
      if (r.paragraph) seenParagraphs.add(r.paragraph);
      const note =
        (r.y - lastTableRow < 65 || (tableTop >= 0 && r.y - tableTop < 400)) &&
        /^(?:notes?|source|ملاحظة|المصدر)\s*[:.]/iu.test(s);
      if (note) noteParagraph = r.paragraph;
      const isNote = note || (!!r.paragraph && noteParagraph === r.paragraph);
      const level = /^(\d{1,2}\.\d{1,2}(?:\.\d{1,2})?)\.?\s+[a-zء-ي]/iu.exec(s);
      if (level && !r.columns && s.length < 160)
        result.headings.push({ ...metric(r), level: level[1].split('.').length - 1 });
      const caption = captionParts(s, r.caption);
      if (caption) {
        const { type, chapter, serial } = caption;
        result.captions.push({
          ...metric(r),
          type,
          chapter,
          serial,
          placement: code ? captionSide({ type, y: r.y }, result, settings) : undefined,
        });
        tableTop = type === 'table' ? r.y : -1;
      }
      if (tableTop >= 0 && r.y > tableTop && r.y - tableTop < 280 && r.columns)
        result.cells.push(...r.cellSizes);
      if (
        !r.columns &&
        /[=≈≠∑∫]/.test(s) &&
        /[+\-×÷*/^∑∫√]/.test(s) &&
        !/[a-z]{5}|[ء-ي]{5}/i.test(s)
      )
        result.equations.push({ size: r.size, wide: r.width >= width * 0.56 });
      if (/^(?:\d{1,3}[.)-]|\(\d{1,3}\))\s*\S+/.test(s) && r.y > height * 0.65 && r.size <= 12) {
        // Tagged notes may wrap before the page locator. Do not borrow
        // a locator from the next footnote, column, or body paragraph.
        let noteText = s;
        if (r.paragraph)
          for (const next of lines.slice(lineIndex + 1, lineIndex + 9)) {
            if (
              next.cell ||
              next.columns ||
              next.paragraph !== r.paragraph ||
              /^(?:\d{1,3}[.)-]|\(\d{1,3}\))\s*\S+/u.test(next.text)
            )
              break;
            noteText += ' ' + next.text;
          }
        const short = /المرجع السابق|المصدر السابق|نفسه|ibid/i.test(noteText);
        if (short) {
          result.shortNotes++;
          if (!result.footnotes) result.shortNoteFirst = true;
        }
        if (!/(?:ص|صفحة|pp?\.)\s*[:.]?\s*\d+/iu.test(noteText)) result.notesWithoutLocator++;
        if (!short && !/[,،:]/.test(noteText)) result.citationsMissingSource++;
        result.footnotes++;
        result.noteNumbers.push(Number(s.match(/\d+/)[0]));
      }
      if (/(?:ترجمة|translated by|as cited in|نقلا عن)/i.test(s)) {
        result.translations++;
        if (!date.test(s)) result.undatedTranslation++;
      }
      if (/personal communication|اتصال شخصي|تواصل شخصي/i.test(s)) {
        result.special++;
        if (!date.test(s)) result.undatedContact++;
      }
      // Used only to compare adjacent titles in this reading. These keys
      // never leave digitalChecks and are not in the aggregate observations.
      const key = /^\s*[[(]?(\d{1,4})[.)\]-]\s*(.{3,})$/u.exec(s);
      if (key) {
        const label = key[2].replace(/^(?:(?:ابن|أبو|ابو)\s+|ال)/u, '').slice(0, 64);
        result.referenceKeys.push({
          num: +key[1],
          arabic: arabic.test(label),
          label,
          scripture: /القرآن الكريم/.test(key[2]),
          year: date.test(s),
          source: /[,،:]/.test(s),
        });
      }
      if (
        r.y > 55 &&
        r.y < height - 70 &&
        s.length >= 42 &&
        !r.columns &&
        !caption &&
        !r.caption &&
        !r.heading &&
        !r.list &&
        !isNote &&
        !/^([•▪◦]|[0-9]{1,3}[.)])\s+/u.test(s) &&
        !level &&
        r.size > 7 &&
        r.size < 19
      ) {
        const lang = arabic.test(s) ? 'AR' : english.test(s) ? 'EN' : null;
        if (lang) result.prose.push({ ...metric(r), lang, line: lineIndex, group: r.paragraph });
        if (
          lang &&
          block &&
          block.lang === lang &&
          (!r.paragraph || (block.first && block.paragraph === r.paragraph)) &&
          r.y - block.y > r.size * 0.9 &&
          r.y - block.y < r.size * 2.5
        ) {
          result.blocks.push({
            lang,
            tagged: !!r.paragraph,
            atTop: block.atTop,
            delta: r.y - block.y,
            size: r.size,
            indent: lang === 'AR' ? r.right - block.right : block.x - r.x,
          });
        }
        block = {
          ...metric(r),
          lang,
          atTop: r === lines[0],
          first: firstInParagraph,
          paragraph: r.paragraph,
        };
      } else block = null;
      if (r.y < height - 55 && s.length > 2 && r.size >= 8 && r.size < 17)
        result.refs.push({
          ...metric(r),
          paragraph: r.paragraph,
          entry: /\((?:(?:1[89]|20)\d\d[a-z]?|n\.d\.)\)/i.test(s),
          chicagoEntry: /^[\p{L}’'-]+(?:\s+[\p{L}’'-]+){0,5}[,،]/u.test(s) && date.test(s),
          numbered: /^\[?\d+[.\])]/.test(s),
        });
    }
    const bottom = lines.filter((r) => r.y < height - 70).at(-1);
    result.endsWithBody =
      !!bottom &&
      bottom.y >= height - 155 &&
      !bottom.heading &&
      !bottom.cell &&
      !bottom.caption &&
      !bottom.list;
    const vocalized = raw?.map((r) => r.str ?? '').join('') ?? str;
    for (const m of vocalized.matchAll(/﴿([^﴾]{1,1500})﴾/gu)) {
      result.verses++;
      const after = vocalized.slice(m.index + m[0].length, m.index + m[0].length + 110);
      if (!/[ء-ي]{2,}.{0,50}[0-9٠-٩]/u.test(after)) result.missingVerseSource++;
      if (!/[\u064b-\u0652]/u.test(m[1])) result.unvocalized++;
    }
    // Distinguish quoted search operands, labels and code literals from
    // attributable passages. Explicit quote tags take precedence.
    for (const m of str.matchAll(/[“"]([^"”]{1,1500})[”"]/gu)) {
      const before = str.slice(Math.max(0, m.index - 100), m.index);
      const after = str.slice(m.index + m[0].length, m.index + m[0].length + 110);
      const marked = lines.some(
        (r) => r.quoted && (r.text.includes(m[1]) || m[1].includes(r.text)),
      );
      const locator = /(?:\bpp?\.|\bpara\.|ص[. ]?)\s*\d+/i.test(after);
      if (
        !marked &&
        !locator &&
        (/(?:\b(?:AND|OR|NOT)|\b(?:label|phrase|term)|(?:Note|ملاحظة):)\s*$/u.test(before) ||
          /^\s*(?:AND|OR|NOT)\b/u.test(after) ||
          /(?:\|\||∥)/u.test(after.slice(0, 5)) ||
          (m[1].trim().split(/\s+/u).length <= 3 &&
            /[\p{L}\d]/u.test(before) &&
            !/(?:\((?:[^()]{1,50}[(,، ]\s*)?(?:19|20)\d{2}[a-z]?\s*\)\s*[,،:]?\s*$)/iu.test(
              before,
            ) &&
            !/^\s*[,،.]?\s*\([^)]{0,70}(?:19|20)\d{2}/u.test(after) &&
            !/(?:said|wrote|states|writes|noted|reported|argues|قال|ذكر|كتب)\s*[:,]?\s*$/iu.test(
              before,
            )))
      )
        continue;
      result.quotations++;
      if (locator) result.locators++;
    }
  }
  return result;
}

// Each rule names its measurable property. A missing required signal is
// unknown. An optional element can be absent only on readable pages.
export function digitalChecks(pages, stats = {}, code, refs, settings) {
  const out = {};
  const ar = code.startsWith('REF1.AR.');
  const lang = ar ? 'AR' : 'EN';

  const first = pages[0]?.digital;
  const list = pages.filter((p) => p.digital);
  const pgs = (ps) => ps.map((p) => p.page);
  const readable =
    (code.startsWith('IUG.PDF.') || !!(stats?.start && stats?.end)) &&
    pages.length > 0 &&
    pages.every((p) => p.blank || p.digital?.readable);
  const put = (id, ok, ps = [], value = '') => {
    out[id] = { state: ok === null ? 'review' : ok ? 'pass' : 'fail', pages: ps, value };
  };
  const skip = (id) => {
    out[id] = { state: readable ? 'na' : 'review', pages: [] };
  };
  const inspect = (id, rows, check, optional = false) => {
    if (!rows.length) {
      if (optional) skip(id);
      else put(id, null);
      return;
    }
    const results = rows.map((r) => ({ ...r, ok: check(r) }));
    const bad = results.filter((r) => r.ok === false),
      unknown = results.filter((r) => r.ok === null || r.ok === undefined);
    const problem = bad.length ? bad : unknown;
    put(id, bad.length ? false : unknown.length ? null : true, [
      ...new Set(problem.map((r) => r.page)),
    ]);
  };
  const face = (r, language, size, bold = settings.coverBold) => {
    if (size && !near(r.size, size, settings.tolerance)) return false;
    if (!r.family || (bold !== null && r.bold === undefined)) return null;
    return r.family === language && (bold === null || r.bold === bold);
  };
  const cover = first?.cover;
  const front = list.filter(
    (p) => p.page > 1 && p.page < (stats?.start || 12) && p.page !== settings.reservedPage,
  );
  const coverRead = first?.readable && cover;
  const degree = code.includes('.PHD.') ? cover?.phd : cover?.master;
  if (code.startsWith('IUG.PDF.')) {
    put('MATH.COVER', coverRead ? cover.university && degree : null, [1]);
    // Ignore text after the front matter. A scan or a truncated search is not proof of absence.
    const boundary =
      pages.find(
        (p) =>
          p.page > 1 &&
          (p.index ||
            // A matched front-matter heading outranks a mention of “introduction” in prose.
            (p.intro &&
              !p.digital?.abstract &&
              !p.digital?.mathDeclaration &&
              !p.digital?.mathApproval) ||
            p.digital?.chapter ||
            p.digital?.referenceTitle),
      )?.page ?? (pages.at(-1)?.page ?? 0) + 1;
    const sheets = pages.filter(
      (p) => p.page > 1 && p.page < boundary && p.page <= 12 && !p.blank && !p.emptySheet,
    );
    const complete =
      !!first?.readable && boundary <= 13 && sheets.every((p) => p.digital?.readable);
    for (const [id, kind] of [
      ['MATH.DECISION', 'approval'],
      ['MATH.DECL', 'declaration'],
      ['MATH.ABSTRACT', 'abstract'],
    ]) {
      const hit = sheets.filter((p) =>
        kind === 'abstract'
          ? p.digital?.abstract === 'AR'
          : kind === 'declaration'
            ? (p.digital?.mathDeclaration ?? p.digital?.declaration)
            : (p.digital?.mathApproval ?? p.digital?.approval),
      );
      const uncertainHeading =
        kind !== 'abstract' && sheets.some((p) => p.digital?.[kind] && !hit.includes(p));
      const missing = !hit.length && complete && !uncertainHeading;
      put(
        id,
        hit.length > 1 || missing
          ? false
          : complete && !uncertainHeading && hit.length === 1
            ? true
            : null,
        pgs(hit),
      );
      if (missing) out[id].absent = true;
      if (hit.length === 1 && out[id].state === 'pass') {
        const before = hit[0].page;
        const wrong = sheets.some(
          (p) =>
            (kind === 'declaration' &&
              (p.digital?.mathApproval || p.digital?.abstract === 'AR') &&
              p.page < before) ||
            (kind === 'approval' && p.digital?.abstract === 'AR' && p.page < before),
        );
        if (wrong) put(id, false, [before]);
      }
    }
    return out;
  }
  if (coverRead) {
    put('COVER.FIELDS', cover.university && cover.faculty && cover.graduate ? true : null, [1]);
    put('COVER.DEGREE', degree ? true : cover.master || cover.phd ? false : null, [1]);
    put('COVER.SUPERVISOR', cover.supervised ? true : null, [1]);
    for (const key of ['EN', 'AR']) {
      const runs = cover[key.toLowerCase()];
      inspect(
        'COVER.TITLE.' + key,
        runs.map((r) => ({ ...r, page: 1 })),
        (r) =>
          face(
            r,
            key,
            key === 'AR' ? (ar || first.guide ? settings.arabicTitle : 0) : settings.englishTitle,
          ),
      );
    }
    put('COVER.AUTHOR', cover.author ? face(cover.author, lang, settings.author) : null, [1]);
    if (cover.when) put('COVER.DATE', face(cover.when, lang, settings.date), [1]);
    else skip('COVER.DATE');
  }
  const abstracts = front.filter((p) => p.digital.abstract);
  const toc = front.find((p) => p.index)?.page;
  if (stats?.start && front.length) {
    const ordered =
      abstracts.length === 2 && abstracts[0].digital.abstract !== abstracts[1].digital.abstract;
    const low = abstracts[0]?.page,
      high = abstracts[1]?.page;
    for (const [key, kind] of [
      ['DECLARATION', 'declaration'],
      ['DECISION', 'approval'],
      ['DEDICATION', 'dedication'],
      ['ACK', 'thanks'],
      ['EPIGRAPH', 'epigraph'],
    ]) {
      const id = 'FRONT.' + key;
      const hits = front.filter((p) => p.digital[kind]);
      if (!hits.length) {
        skip(id);
        continue;
      }
      if (!ordered) {
        put(id, null, pgs(hits));
        continue;
      }
      const pos = hits[0].page;
      put(
        id,
        hits.length === 1 &&
          (['DECLARATION', 'DECISION'].includes(key)
            ? pos < low
            : pos > high && pos < (toc || stats.start)),
        pgs(hits),
      );
    }
  }
  // Covers, declarations and approval sheets can precede the numbered abstracts.
  const start = stats?.start,
    end = stats?.end;
  const main = list.filter((p) => p.page >= start && p.page < end);
  const refsPage = main.find((p) => p.digital.referenceTitle || p.refs)?.page;
  const prosePages = main.filter(
    (p) => p.page < (refsPage || Infinity) && !p.separator && !p.index,
  );
  const collect = (key, ps = prosePages) =>
    ps.flatMap((p) => p.digital[key].map((r) => ({ ...r, page: p.page, width: p.digital.width })));
  const prose = collect('prose').filter((r) => r.lang === lang);
  const bodySize = settings.body;
  inspect('BODY.SIZE', prose, (r) => near(r.size, bodySize, settings.tolerance));
  inspect('BODY.FONT', prose, (r) => face(r, lang, 0, null));
  const blocks = collect('blocks').filter((r) => r.lang === lang);
  // A visible geometric indent is observable even when paragraph styles are lost.
  // A page-local paragraph tag may continue a paragraph across a page
  // break. A flush first line alone cannot establish a new paragraph there.
  const indents = blocks.filter((r) => {
    if (!r.tagged) return r.indent > 8;
    if (!r.atTop || !near(r.indent, 0, 1)) return true;
    const previous = pages[r.page - 2];
    // A page starting after a heading/blank or a short page is a new paragraph.
    return !previous?.digital?.endsWithBody;
  });
  inspect('BODY.INDENT', indents, (r) => near(r.indent, (settings.indentMm * 72) / 25.4, 2));
  // Suppress only a repeated divider. A standalone bad heading still fails.
  const chapters = main.filter(
    (p) =>
      p.digital.chapter &&
      !(
        p.separator &&
        p.digital.chapterLabel &&
        pages[p.page]?.digital?.chapterLabel === p.digital.chapterLabel &&
        !pages[p.page].separator
      ),
  );
  inspect('HEAD.CHAPTER', chapters, (p) => {
    const r = p.digital.chapter;
    if (
      !near(r.size, settings.chapter, settings.tolerance) ||
      !near(r.center, p.digital.width / 2 + settings.chapterOffset, settings.alignmentTolerance) ||
      r.y > p.digital.height * 0.7
    )
      return false;
    if (settings.chapterUnnumbered && p.letter) return false;
    return r.bold === null || r.bold === undefined ? null : r.bold === settings.chapterBold;
  });
  for (const i of [1, 2])
    inspect(
      'HEAD.LEVEL' + i,
      collect('headings').filter((h) => h.level === i),
      (r) =>
        near(r.size, settings['heading' + i], settings.tolerance)
          ? r.bold === null || r.bold === undefined
            ? null
            : r.bold === settings.headingBold
          : false,
      true,
    );
  const caps = collect('captions', main);
  for (const [type, id] of [
    ['table', 'TABLE.CAPTION'],
    ['figure', 'FIG.CAPTION'],
  ]) {
    const subset = caps.filter((c) => c.type === type);
    const series = new Map();
    inspect(
      id,
      subset,
      (c) => {
        const next = (series.get(c.chapter) || 0) + 1;
        series.set(c.chapter, c.serial);
        if (c.placement === null) return null;
        return (
          c.placement !== false &&
          (!settings[type + 'Sequence'] || c.serial === next) &&
          near(c.size, settings.caption, settings.tolerance) &&
          (settings.captionAlignment === 'RIGHT'
            ? near(
                c.center * 2 - c.x,
                c.width - (settings.marginRight * 72) / 25.4,
                settings.alignmentTolerance,
              )
            : settings.captionAlignment === 'CENTER'
              ? near(c.center, c.width / 2 + settings.chapterOffset, settings.alignmentTolerance)
              : near(c.x, (settings.margins[0] * 72) / 25.4, 6))
        );
      },
      true,
    );
  }
  const cells = prosePages.flatMap((p) => p.digital.cells.map((size) => ({ page: p.page, size })));
  inspect(
    'TABLE.SIZE',
    cells,
    (r) =>
      r.size >= settings.cellMin - settings.tolerance &&
      r.size <= settings.cellMax + settings.tolerance,
    !caps.some((c) => c.type === 'table'),
  );
  inspect(
    'EQUATION.SIZE',
    collect('equations'),
    (r) =>
      near(r.size, settings.equation, settings.tolerance) ||
      (r.wide &&
        r.size >= settings.wideMinimum - settings.tolerance &&
        r.size <= settings.equation + settings.tolerance),
    true,
  );
  inspect(
    'BODY.VERSE',
    prosePages.filter((p) => p.digital.verses),
    (p) => p.digital.unvocalized === 0,
    true,
  );
  const indices = front.filter((p) => p.index);
  const links = indices.flatMap((p) => p.rows || []).filter((r) => r.id);
  if (!start || !end) put('LISTS.MATCH', null);
  else if (!caps.length && !links.length) skip('LISTS.MATCH');
  else if (links.length && caps.length)
    put(
      'LISTS.MATCH',
      links.length === caps.length &&
        new Set(links.map((r) => r.id)).size === links.length &&
        new Set(caps.map((c) => c.type + '.' + c.chapter + '.' + c.serial)).size === caps.length &&
        caps.every((c) =>
          links.some(
            (r) =>
              r.id === c.type + ' ' + c.chapter + '.' + c.serial &&
              r.target === c.page &&
              r.printed === pages[c.page - 1]?.letter,
          ),
        ),
    );
  else put('LISTS.MATCH', null);
  const abbr = front.filter((p) => p.digital.abbreviations);
  if (abbr.length)
    put(
      'LISTS.ABBR',
      indices.length ? abbr[0].page > indices.at(-1).page && abbr[0].page < start : null,
      pgs(abbr),
    );
  else skip('LISTS.ABBR');
  const appendix = list.find((p) => p.digital.appendixTitle);
  if (refsPage) put('ORDER.END', !appendix || appendix.page > refsPage, [refsPage]);
  const rl = collect(
    'refs',
    main.filter((p) => p.page >= (refsPage || Infinity)),
  );
  const other = code.includes('.OTHER.');
  // Chicago puts the publication year at the end, often without parentheses.
  if (code.includes('.CHICAGO18NB.')) {
    for (const row of rl) row.entry = row.chicagoEntry;
  }
  const referenceRows = rl.filter((r) => (other ? r.numbered : r.entry));
  const scripture = prosePages.filter((p) => p.digital.verses);
  const checkVerses = (p) => (p.digital.missingVerseSource === 0 ? true : null);
  const chicago = code.includes('.CHICAGO18NB.');
  if (!other && !chicago) {
    inspect(
      'APA.SPECIAL',
      prosePages.filter((p) => p.digital.special || p.digital.verses),
      (p) => (p.digital.undatedContact ? null : checkVerses(p)),
      true,
    );
    inspect(
      'APA.TRANSLATED',
      main.filter((p) => p.digital.translations),
      (p) => (p.digital.undatedTranslation ? null : true),
      true,
    );
  }
  if (refs?.entries > 1 && Array.isArray(refs.coverage?.gaps)) {
    inspect(
      'REF.GAP',
      refs.coverage.gaps,
      (r) =>
        r.gap >= r.size * settings.refGapMin &&
        (!first?.guide || r.gap <= r.size * settings.refGapMax),
    );
  } else if (referenceRows.length > 1) {
    const gaps = rl.flatMap((r, i) =>
      i > 0 && (other ? r.numbered : r.entry) && rl[i - 1].page === r.page
        ? [{ page: r.page, gap: r.y - rl[i - 1].y, size: r.size }]
        : [],
    );
    inspect(
      'REF.GAP',
      gaps,
      (r) =>
        r.gap >= r.size * settings.refGapMin &&
        (!first?.guide || r.gap <= r.size * settings.refGapMax),
    );
  } else if (referenceRows.length === 1 && (other || refs?.entries === 1)) skip('REF.GAP');
  if (ar) {
    const indented = rl.flatMap((r, i) =>
      i > 0 &&
      !(other ? r.numbered : r.entry) &&
      (other ? rl[i - 1].numbered : rl[i - 1].entry) &&
      rl[i - 1].page === r.page
        ? [{ page: r.page, delta: rl[i - 1].right - r.right }]
        : [],
    );
    inspect(
      'REF.AR.INDENT',
      indented,
      (r) => near(r.delta, (settings.hangingMm * 72) / 25.4, 2),
      referenceRows.length > 0,
    );
  }
  if (code.includes('.OTHER.')) {
    const notes = prosePages.filter((p) => p.digital.footnotes);
    inspect(
      'HUM.NOTE',
      notes,
      (p) => p.digital.noteNumbers.every((n, i, a) => (i === 0 ? n === 1 : n === a[i - 1] + 1)),
      true,
    );
    inspect('HUM.SCRIPTURE', scripture, checkVerses, true);
    inspect(
      'HUM.REPEAT',
      notes.filter((p) => p.digital.shortNotes),
      (p) => !p.digital.shortNoteFirst,
      true,
    );
    inspect(
      'HUM.SOURCE',
      notes,
      (p) => (p.digital.notesWithoutLocator || p.digital.citationsMissingSource ? null : true),
      true,
    );
    const books = collect(
      'referenceKeys',
      main.filter((p) => p.page >= (refsPage || Infinity)),
    );
    if (books.length) {
      const sorted = new Intl.Collator('ar', { sensitivity: 'base' });
      const previous = books.slice(0, -1);
      put(
        'HUM.LIST',
        books.every((b, i) => !b.scripture && b.num === i + 1),
        books.filter((b, i) => b.scripture || b.num !== i + 1).map((b) => b.page),
      );
      if (books.length === 1) skip('HUM.ORDER');
      else
        put(
          'HUM.ORDER',
          previous.every((b, i) =>
            b.arabic === books[i + 1].arabic
              ? sorted.compare(b.label, books[i + 1].label) <= 0
              : b.arabic,
          ),
        );
      inspect('HUM.TYPES', books, (b) => (b.source && b.year ? true : null));
    }
    return out;
  }
  if (chicago) {
    const measures = refs?.coverage?.chicago;
    for (const k of ['NOTES', 'FULL', 'SHORT', 'BIB', 'ARTICLE']) {
      const id = 'CHI.' + k;
      const value = measures?.[k];
      if (
        !readable ||
        !refsPage ||
        !refs?.entries ||
        refs.unavailable ||
        refs.style !== 'CHICAGO18NB'
      )
        put(id, null);
      else if (value === 'na') skip(id);
      else put(id, value ?? null);
    }
    return out;
  }
  const quotes = prosePages.filter((p) => p.digital.quotations);
  inspect(
    'APA.QUOTE',
    quotes,
    (p) => (p.digital.quotations === p.digital.locators ? true : null),
    true,
  );
  if (!refs?.entries || refs.unavailable) return out;
  const issues = [...(refs.review || []), ...(refs.findings || [])];
  const coverage = refs.coverage || {};
  const evidence = (id, ok, codes) => {
    const hits = issues.filter((i) => codes.includes(i.code));
    const counts = hits.length ? String(hits.length) : '';
    put(
      id,
      hits.length
        ? hits.some((h) => ['DOI_FORMAT', 'APA_OTHERS', 'APA_DATE', 'ORDER'].includes(h.code))
          ? false
          : null
        : ok
          ? true
          : null,
      [],
      counts,
    );
  };
  evidence('APA.YEAR', coverage.dated === refs.entries, ['DATE', 'APA_DATE']);
  evidence('APA.SOURCE', coverage.complete === refs.entries, [
    'TITLE',
    'ELEMENTS',
    'APA_PERIOD',
    'APA_SOURCE',
    'AUTHOR',
    'DATE',
  ]);
  evidence('APA.NAMES', coverage.names === refs.entries, ['AUTHORS', 'APA_OTHERS', 'AUTHOR']);
  if (refs.entries === 1) skip('APA.ORDER');
  else evidence('APA.ORDER', coverage.sortedPairs === refs.entries - 1, ['ORDER', 'SECTIONS']);
  if (coverage.dois === 0 && !issues.some((i) => i.code === 'DOI')) skip('APA.DOI');
  else evidence('APA.DOI', coverage.dois > 0, ['DOI', 'DOI_FORMAT', 'DOI_REPEAT']);
  return out;
}
