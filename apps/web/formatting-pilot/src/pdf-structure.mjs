// Bound semantic extraction independently of text/raster resource limits.
// Keep page-local numeric group IDs, never names, alt text or PDF object IDs.
export function structuredText(items, tree) {
  const meanings = new Map();
  const structure = { complete: !!tree, entry: false, citation: false };
  let count = 0,
    group = 0,
    cellGroup = 0;
  function walk(t, context, depth) {
    if (!t || depth > 64 || ++count > 80000) throw Error('STRUCTURE_LIMIT');
    const role = t.role;
    let info = context;
    if (role === 'BibEntry') structure.entry = true;
    if (role === 'Reference') structure.citation = true;
    if (
      [
        'P',
        'H',
        'H1',
        'H2',
        'H3',
        'H4',
        'H5',
        'H6',
        'Caption',
        'TD',
        'TH',
        'LBody',
        'BlockQuote',
        'Quote',
        'BibEntry',
        'Reference',
        'Lbl',
      ].includes(role)
    ) {
      info = { ...context };
      if (role === 'P') info.paragraph = ++group;
      else if (role === 'Quote' || role === 'BlockQuote') info.quoted = true;
      else if (['TD', 'TH'].includes(role)) {
        info.cell = true;
        info.cellId = ++cellGroup;
      } else if (['LBody', 'Lbl'].includes(role)) info.list = true;
      else if (role === 'Caption') info.caption = true;
      else if (/^H[1-6]?$/.test(role)) info.heading = role;
    }
    if (t.id) {
      if (meanings.has(t.id)) {
        structure.complete = false;
        meanings.set(t.id, null);
      } else meanings.set(t.id, info);
    }
    for (const child of t.children || []) walk(child, info, depth + 1);
  }
  if (tree)
    try {
      walk(tree, {}, 0);
    } catch {
      meanings.clear();
      structure.complete = false;
    }
  const stack = [],
    raw = [];
  let mapped = 0;
  for (const it of items) {
    if (it.type === 'endMarkedContent') {
      if (!stack.length) structure.complete = false;
      stack.pop();
    } else if (it.type === 'beginMarkedContentProps' || it.type === 'beginMarkedContent') {
      if (stack.length >= 128) throw Error('STRUCTURE_LIMIT');
      if (it.id && !meanings.has(it.id)) structure.complete = false;
      stack.push(it.id ? meanings.get(it.id) : stack.at(-1));
    } else if (typeof it.str === 'string') {
      const semantics = stack.at(-1);
      if (semantics && it.str.trim()) mapped++;
      raw.push(semantics ? { ...it, semantics } : it);
    }
  }
  if (stack.length || (!mapped && raw.some((it) => it.str.trim()))) structure.complete = false;
  return { raw, structure };
}

const types =
  /^(table|figure|جدول|شكل|الشكل|الجدول)\s*[:：]?\s*(\(?)\s*(\d{1,4})\s*[.-]\s*(\d{1,4})\s*(\)?)\s*([:：.،–—-]?)\s*(.*)$/iu;
// Plain "Table 2.1 shows ..." is prose. Only a caption marker or
// explicit structure, not a recurring number in the text, establishes a label.
export function captionParts(text, tagged = false, index = false) {
  const m = types.exec(text.trim().replace(/[٠-٩۰-۹]/gu, (c) => String(c.charCodeAt(0) & 15)));
  if (!m || !!m[2] !== !!m[5]) return null;
  if (!tagged && !index && !m[6] && !m[2]) return null;
  if (!tagged && !index && m[6] === '.' && !m[7]) return null;
  if (
    !tagged &&
    !index &&
    !m[6] &&
    /^(?:shows?|summari[sz]es?|illustrates?|presents?|describes?|is|are|provides?|يوضح|يبين|يعرض|توضح|تبين)(?:\s|$)/iu.test(
      m[7],
    )
  )
    return null;
  const type = /table|جدول/i.test(m[1]) ? 'table' : 'figure';
  return { type, chapter: +m[3], serial: +m[4], id: type + ' ' + +m[3] + '.' + +m[4] };
}

export function pdfReferenceCollector() {
  const lines = [];
  let unread = 0,
    size = 0;
  function collect(items, i) {
    const start = lines.length;
    let current = '',
      left = Infinity,
      right = -Infinity,
      cell = false,
      cellId,
      paragraph,
      height = 0,
      y = null;
    const flush = () => {
      if (current.trim())
        lines.push({
          text: current.trim(),
          where: 'صفحة ' + i,
          left,
          right,
          page: i,
          y,
          height,
          cell,
          cellId,
          paragraph,
        });
      cell = false;
      cellId = undefined;
      paragraph = undefined;
      height = 0;
      y = null;
      current = '';
      left = Infinity;
      right = -Infinity;
    };
    for (const item of items) {
      if (typeof item.str !== 'string') continue;
      size += item.str.length;
      if (size > 2500000 || lines.length > 40000) throw new Error('LIMIT');
      const baseline = item.transform[5];
      if (y !== null && Math.abs(y - baseline) > Math.max(3, item.height * 0.45)) flush();
      if (item.str.trim()) {
        const tag = item.semantics;
        if (
          current.trim() &&
          (cellId !== tag?.cellId || (paragraph && tag?.paragraph && tag.paragraph !== paragraph))
        )
          flush();
        cellId = tag?.cellId;
        cell ||= !!tag?.cell;
        paragraph ??= tag?.paragraph;
        height = Math.max(height, item.height);
        const x = item.transform[4];
        left = Math.min(left, x);
        right = Math.max(right, x + item.width);
      }
      y = baseline;
      current += item.str;
      if (item.hasEOL) flush();
    }
    flush();
    if (lines.length === start) unread++;
  }
  return { collect, data: () => ({ lines, unread, notes: [], format: 'PDF' }) };
}
