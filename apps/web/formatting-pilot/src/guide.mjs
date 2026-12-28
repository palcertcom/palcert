const fold = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\u0640|[\u064b-\u065f]/gu, '')
    .replace(/[أإآ]/gu, 'ا')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
const matches = (s, key) => (' ' + s + ' ').includes(' ' + fold(key) + ' ');
const position = (s) => {
  if (/^(?:table of contents|contents|(?:قائمة|فهرس) المحتويات)/iu.test(s)) return 1;
  if (/^(?:list of tables|(?:قائمة|فهرس) الجداول)/iu.test(s)) return 2;
  if (/^(?:list of (?:figures|illustrations)|(?:قائمة|فهرس) (?:الاشكال|الصور))/iu.test(s)) return 3;
  if (/^(?:list of appendices|(?:قائمة|فهرس) الملاحق)/iu.test(s)) return 4;
  return 0;
};

// Measurements are transient. No page strings or reference keys enter the report.
export function guidePage(lines, summary, height, code, ink = [], settings) {
  const first = fold(lines[0]?.text || '');
  const g = {
    index: position(first),
    special: /^(?:فهرس|قائمة) (?:الايات|الاحاديث|الاثار)/u.test(first),
    misplaced:
      !summary.index &&
      lines
        .slice(1)
        .some(
          (l) =>
            l.bold === settings.chapterBold &&
            l.size >= settings.chapter - settings.tolerance &&
            !l.cell &&
            /^(?:chapter (?:\d+|[ivx]+|one|two|three|four|five|six|seven|eight|nine|ten)|الفصل \S+)$/.test(
              fold(l.text),
            ),
        ),
    evidence: lines.length > 1,
    table: lines
      .filter(
        (l) => l.cell || (l.columns && !l.caption && !/^(?:table|figure|شكل|جدول)/i.test(l.text)),
      )
      .map((l) => l.y),
    ink,
    abbreviations: [],
    citations: [],
    authors: [],
  };
  if (summary.page === 1) {
    const phd = code.includes('.PHD.'),
      ar = code.startsWith('REF1.AR.');
    const rows = lines.map((l) => fold(l.text));
    const names = settings.programme.split('|').filter(Boolean);
    const header = rows
      .filter(
        (s, i) =>
          lines[i].y < height * 0.45 &&
          (lines[i].size < 15 || /program|department|تخصص|برنامج|قسم/.test(s)),
      )
      .join(' ');
    const programmePresent = (s) =>
      names.length
        ? names.some((n) => matches(s, n))
        : /\b(?:department|programme?) (?:of |in )?\w+|(?:برنامج|قسم|تخصص) \S+/u.test(s);
    g.program = programmePresent(header);
    const idx = rows.findIndex((s) =>
      /^(?:supervised by|supervisors?|supervision|اشراف|المشرف)/.test(s),
    );
    const who =
      idx < 0
        ? ''
        : rows[idx]
            .replace(/^(?:supervised by|supervisors?|supervision|اشراف|المشرف)/, '')
            .trim() ||
          rows[idx + 1] ||
          '';
    g.supervisor =
      who.split(' ').length >= 2 &&
      !/thesis|submitted|degree|قدمت|استكمال|اطروحة|متطلبات|رسالة|\d{4}/.test(who);
    const start = rows.findIndex((s) =>
      /\bsubmitted(?! by)\b|استكمال|متطلبات|قدمت هذه|قدم هذا/.test(s),
    );
    const statement = start < 0 ? [] : lines.slice(start, start + 6);
    const phrase = fold(statement.map((l) => l.text).join(' '));
    const degree = phd
      ? /doctorate|doctoral|doctor of philosophy|ph d|phd|دكتوراه/
      : /\bmaster|ماجستير/;
    const finish = statement.findIndex((l) => degree.test(fold(l.text)));
    const body = statement.slice(0, finish + 1);
    const wording = ar
      ? /استكمال/.test(phrase) && /متطلبات/.test(phrase) && /درجة/.test(phrase)
      : /submitted (?:in|for) (?:partial )?fulfil{1,2}ment/.test(phrase) &&
        /requirements? (?:for|of) (?:the )?degree/.test(phrase);
    g.degree =
      finish >= 0 &&
      wording &&
      programmePresent(phrase) &&
      body.every(
        (l) =>
          l.family === (ar ? 'AR' : 'EN') &&
          l.bold === settings.coverBold &&
          Math.abs(l.size - settings.degree) <= settings.tolerance,
      );
  }
  if (!summary.index && summary.page > 1)
    for (const l of lines) {
      if (l.cell || l.list || l.text.length > 1500) continue;
      const s = l.text;
      const key = (n, y) => fold(n) + '/' + y.toLowerCase();
      const ref = /^([\p{L}’-]+)[,،].{0,210}?\(((?:19|20)\d{2}[a-z]?)\)/iu.exec(s);
      if (ref) g.authors.push(key(ref[1], ref[2]));
      else if (code.includes('.APA7.')) {
        for (const m of s.matchAll(
          /(?:[(;؛]\s*|\b)([\p{Lu}ء-ي][\p{L}’-]+)(?:\s+(?:et al\.|واخرون|وآخرون|&\s+\p{L}+))?\s*(?:[,،]\s*|\(\s*)((?:19|20)\d{2}[a-z]?)(?=[,،;؛)])/gu,
        )) {
          if (!/^(?:figure|table|chapter|page|شكل|جدول|صفحة|سنة|عام)$/i.test(m[1]))
            g.citations.push(key(m[1], m[2]));
        }
      }
      if (!summary.refs && !l.heading && s.length > 35)
        for (const m of s.matchAll(/\(([A-Z]{2,9})\)/g)) g.abbreviations.push(m[1]);
    }
  return g;
}

const median = (a) => a.slice().sort((a, b) => a - b)[Math.floor(a.length / 2)];
// Estimate visible baseline geometry, not the two independent Word settings.
export function spacing(pages, lang, settings) {
  const indent = (settings.indentMm * 72) / 25.4;
  const ar = lang === 'AR',
    within = [],
    between = [];
  for (const { page, digital: d } of pages) {
    const lines = d.prose.filter((l) => l.lang === lang);
    for (let i = 1; i < lines.length; i++) {
      const a = lines[i - 1],
        b = lines[i],
        delta = b.y - a.y;
      if (
        b.line !== a.line + 1 ||
        Math.abs(a.size - b.size) > settings.tolerance ||
        delta < a.size * 0.8
      )
        continue;
      const shift = ar ? a.right - b.right : b.x - a.x;
      const next =
        a.group && b.group ? a.group !== b.group : shift > 8 && Math.abs(shift - indent) < 6;
      if (next) between.push({ delta, page });
      else if (Math.abs(shift) < 4 || Math.abs(shift + indent) < 6)
        within.push({ delta, page, size: b.size });
    }
  }
  const estimate = (rows, bad, min) => {
    const pages = [...new Set(rows.filter(bad).map((x) => x.page))];
    return { state: pages.length ? 'fail' : rows.length >= min ? 'pass' : 'review', pages };
  };
  const baseline = median(within.map((x) => x.delta));
  return {
    'BODY.LEADING': estimate(
      within,
      (r) => {
        const ratio = r.delta / r.size;
        return ratio < settings.leading[0] || ratio > settings.leading[1];
      },
      2,
    ),
    'BODY.PARAGRAPH': !baseline
      ? { state: 'review', pages: [] }
      : estimate(
          between,
          (r) => {
            const extra = r.delta - baseline;
            return (
              Math.min(
                Math.abs(extra - settings.paragraphGap),
                Math.abs(extra - 2 * settings.paragraphGap),
              ) > 2
            );
          },
          1,
        ),
  };
}

export function captionSide(c, page, settings) {
  const g = page.guide;
  if (!g) return null;
  const ys = c.type === 'table' ? g.table : g.ink;
  const above = ys.filter((y) => y < c.y - 8).at(-1);
  const below = ys.find((y) => y > c.y + 4);
  const before = c.y - (above ?? -Infinity),
    after = (below ?? Infinity) - c.y;
  if (Math.min(before, after) > 120 || Math.abs(before - after) < 8) return null;
  return (c.type === 'table' ? settings.tableAbove : settings.figureAbove) === after < before;
}

export function guideChecks(pages, stats, code, settings) {
  const ar = code.startsWith('REF1.AR.'),
    lang = ar ? 'AR' : 'EN';
  const main = pages.filter((p) => p.page >= stats.start && p.page < stats.end && p.digital?.guide);
  const front = pages.filter((p) => p.page > 1 && p.page < stats.start);
  const refs = main.find((p) => p.digital.referenceTitle || p.refs)?.page;
  const prose = main.filter((p) => p.page < (refs ?? Infinity) && !p.separator && !p.index);

  const common = spacing(prose, lang, settings),
    final = {},
    pre = {};
  function set(obj, id, ok, locations = []) {
    obj[id] = {
      state: ok === null || ok === undefined ? 'review' : ok ? 'pass' : 'fail',
      pages: locations,
    };
  }
  const cover = pages[0]?.digital;
  if (cover?.cover && cover.guide) {
    const g = cover.guide;
    if (!g.program) set(common, 'COVER.FIELDS', null, [1]);
    if (!g.supervisor) set(common, 'COVER.SUPERVISOR', null, [1]);
    if (!g.degree) set(common, 'COVER.DEGREE', null, [1]);
    if (!cover.cover.when) set(final, 'COVER.DATE', null, [1]);
    const a = cover.cover.ar[0],
      e = cover.cover.en[0];
    if (a && e && (ar ? a.y >= e.y : e.y >= a.y))
      set(common, ar ? 'COVER.TITLE.AR' : 'COVER.TITLE.EN', false, [1]);
  }
  const hit = (k) => front.filter((p) => p.digital?.[k]);
  const decl = hit('declaration'),
    decision = hit('approval'),
    abs = hit('abstract');
  const required = (ps, n) => ps.length === 1 && ps[0].page === n;
  set(
    final,
    'FRONT.DECLARATION',
    required(decl, settings.declarationPage)
      ? decl[0].digital.guide.evidence
        ? true
        : null
      : decl.length
        ? false
        : null,
    [settings.declarationPage],
  );
  set(
    final,
    'FRONT.DECISION',
    required(decision, settings.approvalPage)
      ? decision[0].digital.guide.evidence
        ? true
        : null
      : decision.length
        ? false
        : null,
    [settings.approvalPage],
  );
  final['FRONT.RESERVED'] = { state: 'na', pages: [] };
  if (decision.length)
    set(
      pre,
      'FRONT.DECISION',
      false,
      decision.map((p) => p.page),
    );
  if (decl.length && !required(decl, settings.declarationPage))
    set(
      pre,
      'FRONT.DECLARATION',
      false,
      decl.map((p) => p.page),
    );
  if (
    abs.length !== 2 ||
    abs[0].page !== settings.abstractPages[0] ||
    abs[1].page !== settings.abstractPages[1] ||
    abs[0].digital.abstract !== lang ||
    abs[1].digital.abstract === lang
  )
    set(
      common,
      'ABSTRACT.ORDER',
      abs.length === 2 ? false : null,
      abs.map((p) => p.page),
    );
  const indices = front.filter((p) => p.index || p.digital?.guide?.index);
  let previous = abs[1]?.page ?? settings.abstractSecond;
  for (const [tag, id] of [
    ['epigraph', 'FRONT.EPIGRAPH'],
    ['dedication', 'FRONT.DEDICATION'],
    ['thanks', 'FRONT.ACK'],
  ]) {
    const hits = hit(tag);
    if (!hits.length) continue;
    const n = hits[0].page,
      next = pages[n];
    const boundary =
      next?.index ||
      next?.digital?.guide?.index ||
      next?.digital?.thanks ||
      next?.digital?.dedication ||
      next?.digital?.epigraph;
    if (hits.length !== 1 || n <= previous || n >= (indices[0]?.page ?? 0) || !boundary)
      set(common, id, boundary ? false : null, [n]);
    previous = n;
  }
  const misplaced = main.filter(
    (p) =>
      p.digital.guide.misplaced ||
      (settings.chapterUnnumbered && p.digital.chapter && !p.separator && p.digital.prose.length),
  );
  if (misplaced.length)
    set(
      common,
      'HEAD.CHAPTER',
      false,
      misplaced.map((p) => p.page),
    );
  const kinds = indices.map((p) => p.digital.guide.index).filter(Boolean);
  const hasAppendix = pages.find((p) => p.page >= stats.start && p.digital?.appendixTitle);
  if (
    kinds[0] !== 1 ||
    (hasAppendix &&
      !indices.some((p) => p.rows?.some((r) => r.target === hasAppendix.page)) &&
      !kinds.includes(4))
  )
    set(
      common,
      'TOC.MATCH',
      null,
      indices.map((p) => p.page),
    );
  const caps = main.flatMap((p) => p.digital.captions);
  if (
    (caps.some((c) => c.type === 'table') && !kinds.includes(2)) ||
    (caps.some((c) => c.type === 'figure') && !kinds.includes(3)) ||
    (kinds.includes(3) && kinds.indexOf(2) > kinds.indexOf(3))
  )
    set(
      common,
      'LISTS.MATCH',
      null,
      indices.map((p) => p.page),
    );
  const terms = new Set(prose.flatMap((p) => p.digital.guide.abbreviations));
  if (!ar && !hit('abbreviations').length && terms.size) set(common, 'LISTS.ABBR', null);
  if (ar && refs && pages.some((p) => p.page > refs && p.digital?.guide?.special))
    set(common, 'ORDER.END', false, [refs]);
  if (code.includes('.APA7.') && refs) {
    const calls = new Set(prose.flatMap((p) => p.digital.guide.citations));
    const authors = main.filter((p) => p.page >= refs).flatMap((p) => p.digital.guide.authors);
    if (calls.size) {
      const names = new Set(authors);
      const orphan = prose.filter((p) => p.digital.guide.citations.some((k) => !names.has(k)));
      set(
        common,
        'APA.CITE',
        orphan.length ? null : true,
        orphan.map((p) => p.page),
      );
      set(
        common,
        'APA.PAIR',
        !orphan.length && authors.every((n) => calls.has(n)) && names.size === authors.length
          ? true
          : null,
        [refs],
      );
    } else if (authors.length) {
      set(common, 'APA.CITE', null);
      set(common, 'APA.PAIR', null, [refs]);
    }
  }
  return { common, pre, final };
}

// Use rendered pixels outside text bands. Keep only coarse vertical positions,
// never image data. Ambiguous proximity is unresolved, not a placement pass.
export function graphicRows(canvas, items, v, summary) {
  if (summary.index || !items.some((i) => /figure|شكل/i.test(i.s))) return [];
  const w = canvas.width,
    h = canvas.height;
  const data = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  const text = new Uint8Array(h),
    result = [];
  for (const l of items)
    text.fill(
      1,
      Math.max(0, Math.floor(((l.y - l.size * 1.1) * h) / v.height)),
      Math.max(0, Math.ceil(((l.y + l.size * 0.36) * h) / v.height)),
    );
  for (let y = 0; y < h; y += 4) {
    if (text[y]) continue;
    let marks = 0;
    for (let x = 0; x < w; x += 4) {
      const at = 4 * (y * w + x);
      if (Math.min(data[at], data[at + 1], data[at + 2]) < 230) marks++;
    }
    if (marks > 3) result.push((y * v.height) / h);
  }
  return result;
}
