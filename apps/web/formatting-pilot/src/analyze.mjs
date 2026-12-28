import { structuredText, captionParts } from './pdf-structure.mjs';
// All measurements stay in the browser. Only structural labels, counts and
// coordinates pass from a page to the cross-page decision stage.
const mm = 25.4 / 72;
const label = /^(?:[0-9]{1,5}|[ivxlcdm]{1,10}|[أ-غف-ي])$/i;
const normalize = (s) =>
  s
    .normalize('NFKC')
    .replace(/[\u200b-\u200f\u202a-\u202e\u0640]|[\u064b-\u065f]/g, '')
    .replace(/[٠-٩۰-۹]/g, (d) => String(d.charCodeAt(0) & 15))
    .trim();
const makeItem = (t, v) => ({
  s: normalize(t.str),
  fontName: t.fontName,
  // Some exporters synthesize italics by shearing a regular font.
  slanted:
    Math.abs(t.transform[1]) < 0.01 && Math.abs(t.transform[2]) > 0.09 * Math.abs(t.transform[3]),
  semantics: t.semantics,
  x: t.transform[4] - v.viewBox[0],
  y: v.viewBox[3] - t.transform[5],
  w: t.width,
  size: t.height,
});
const number = (s) => (/^[1-9]\d{0,4}$/.test(s || '') ? Number(s) : null);

function bounds(ctx, w, h, scale, footer) {
  const data = ctx.getImageData(0, 0, w, h).data;
  let left = w,
    right = -1,
    top = h,
    bottom = -1;
  const x0 = footer ? Math.floor((footer.x - 1) * scale) : 0,
    x1 = footer ? Math.ceil((footer.x + footer.w + 1) * scale) : 0;
  const y0 = footer ? Math.floor((footer.y - footer.size * 1.15) * scale) : h,
    y1 = footer ? Math.ceil((footer.y + footer.size * 0.4) * scale) : h;
  let xMin = w,
    yMin = h,
    xMax = -1,
    yMax = -1;
  let fl = w,
    fr = -1;
  for (let y = 0; y < h; y++) {
    let a = w,
      b = -1;
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
      if (data[i] === 255 && data[i + 1] === 255 && data[i + 2] === 255) continue;
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = y;
      if (data[i] + 2 * data[i + 1] + data[i + 2] >= 784) continue;
      if (y >= y0 && y < y1 && x >= x0 && x < x1) {
        fl = Math.min(fl, x);
        fr = Math.max(fr, x);
        continue;
      }
      if (x < a) a = x;
      b = x;
    }
    if (b >= 0) {
      left = Math.min(a, left);
      right = Math.max(b, right);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return {
    box: xMax < 0 ? [0, 0, 0, 0] : [xMin, yMin, xMax + 1, yMax + 1],
    ink: right < 0 ? null : [left, top, right + 1, bottom + 1].map((x) => x / scale),
    center: fr < 0 ? null : (fl + fr + 1) / (2 * scale),
  };
}

function englishRows(items) {
  return items
    .filter((t) => !t.semantics?.cell && /^(?:Figure|Table)(?:\s|\(|$)/i.test(t.s))
    .map((t) => {
      const parts = items
        .filter((p) => p.size > 3 && Math.abs(p.y - t.y) < 2.5 && p.x >= t.x - 1)
        .sort((a, b) => a.x - b.x);
      const prefix = parts
        .map((p) => p.s)
        .join(' ')
        .slice(0, 150);
      const match = captionParts(prefix, t.semantics?.caption);
      return match ? { id: match.id, size: t.size, y: t.y } : null;
    })
    .filter(Boolean);
}
function extractRows(items, links, ar) {
  const rows = [];
  const unreadRows = [];
  let pending = null;
  for (const [position, link] of links.entries()) {
    const loc = { linkNo: position + 1, top: link.top, bottom: link.bottom, target: link.target };
    const local = items
      .filter((it) => it.y >= link.top - 0.15 && it.y <= link.bottom + 0.15)
      .sort((a, b) => a.x - b.x);
    const edge = ar ? local[0] : local.at(-1);
    let val = edge?.s.replace(/^[. …]+|[. …]+$/g, '') || '';
    if (!ar && /^\d+$/.test(val)) {
      let right = edge.x;
      for (let i = local.length - 2; i >= 0 && val.length < 5; i--) {
        const prev = local[i];
        if (
          !/^\d{1,4}$/.test(prev.s) ||
          Math.abs(right - prev.x - prev.w) > 1.4 ||
          Math.abs(prev.y - edge.y) > 1
        )
          break;
        val = prev.s + val;
        right = prev.x;
      }
    }
    const clear = label.test(val) && (ar ? edge.x < 125 : edge.x + edge.w > 440);
    if (!clear) {
      if (pending) unreadRows.push(pending);
      pending = { ...loc, anchor: link.anchor };
      continue;
    }
    if (
      pending &&
      (!link.target || pending.target !== link.target || pending.anchor !== link.anchor)
    )
      unreadRows.push(pending);
    const prefix = local
      .map((p) => p.s)
      .join('')
      .slice(0, 48);
    const m =
      captionParts(prefix, false, true) ||
      (ar
        ? captionParts(
            local
              .slice()
              .reverse()
              .map((t) => t.s)
              .join(''),
            false,
            true,
          )
        : null);
    rows.push({
      ...loc,
      printed: val,
      id: m?.id ?? null,
    });
    pending = null;
  }
  if (pending) unreadRows.push(pending);
  return { rows, unread: unreadRows.length, unreadRows };
}

export function summarize(items, links, view, page, ar, measure, settings = undefined) {
  const { width: w, height: h } = view;
  const f = items
    .filter(
      (t) =>
        t.y > h - 91 &&
        Math.abs(
          t.x +
            t.w / 2 -
            (settings?.numberAlignment === 'LEFT'
              ? settings.marginLeft / mm
              : settings?.numberAlignment === 'RIGHT'
                ? w - settings.marginRight / mm
                : w / 2),
        ) < 46 &&
        t.size <= 21 &&
        (label.test(t.s) || /^[0-9.]{1,5}$/.test(t.s)),
    )
    .sort((a, b) => b.y - a.y)[0];
  const body = items.filter((t) => t !== f);
  const first = body
    .slice(0, 8)
    .map((t) => t.s)
    .join(' ')
    .slice(0, 140);
  // Some PDF writers emit each Arabic glyph as a separate visual run.
  // Reassemble only the first line for exact heading recognition. Keep
  // individual glyphs out of word counts, including in the 200-word rule.
  const line = body.slice(0, 120).filter((t) => Math.abs(t.y - body[0].y) < 2);
  const topLine = (sign) =>
    [...line]
      .sort((a, b) => sign * (a.x - b.x))
      .map((t) => t.s)
      .join('')
      .replace(/\s+/g, '')
      .replace(/[:.]$/, '');
  const firstEn = topLine(1),
    firstAr = topLine(-1);
  const intro =
    (line[0]?.size >= (ar ? 14.7 : 12.6) &&
      (/^(?:ال)?مقدمة$/.test(firstAr) || /^introduction$/i.test(firstEn))) ||
    body
      .slice(0, 14)
      .some((t) => t.size >= (ar ? 14.7 : 12.6) && /(مقدم[ةه]|introduction)/i.test(t.s));
  const index =
    links.length > 0 &&
    (body.some((t) => /\.{3}|…/.test(t.s)) ||
      /list of|table of contents|فهرس/i.test(first) ||
      (links.length >= 3 && body.some((t) => /^(?:Figure|Table)\s*\(/i.test(t.s))));
  const { rows, unread, unreadRows } = index
    ? extractRows(body, links, ar)
    : { rows: [], unread: 0 };
  // Match a standalone heading rather than a mention in prose or an index.
  const abstractLanguage = index
    ? null
    : /^abstract$/i.test(firstEn)
      ? 'EN'
      : /^(?:ال)?ملخص(?:الرسالة|الدراسة)?$/.test(firstAr)
        ? 'AR'
        : null;
  const words =
    abstractLanguage === 'AR'
      ? body
          .filter((t) => Math.abs(t.y - body[0].y) >= 2)
          .flatMap((t) => t.s.match(/[ء-ي]+/g) || [])
      : [];
  const heading = body
    .filter((t) => t.size >= 17)
    .map((t) => t.s)
    .join(' ')
    .slice(0, 90);
  const separator = body.length < 18 && body.some((t) => t.size >= 23);
  const appendix = /(?:appendi[xc]|[مﻣ]لاحق|مالحق)/i.test(heading);
  const refs =
    !index &&
    !body[0]?.semantics?.cell &&
    (/(?:references|bibliography|[مﻣ]راجع|مصادر)/i.test(heading) ||
      /^(?:references|bibliography|المراجع|قائمة المراجع)$/i.test(body[0]?.s || ''));
  const { ink, center } = measure(f);
  const margins =
    ink && [ink[0], w - ink[2], ink[1], h - ink[3]].map((x) => Math.round(x * mm * 100) / 100);
  if (body.filter((t) => /^(?:Figure|Table)(?:\s|\(|$)/i.test(t.s)).length > 200)
    throw new Error('LIMIT');
  const caps = index ? [] : englishRows(body);
  const arabicCaptions =
    ar && !index ? body.filter((t) => /^جدول(?:\s|$)/.test(t.s) && t.size > 10 && t.size < 13) : [];
  if (arabicCaptions.length > 200) throw new Error('LIMIT');
  const small = arabicCaptions.some((c) =>
    body.some(
      (t) =>
        t.y > c.y + 8 &&
        t.y < Math.min(c.y + 240, h - 80) &&
        t.size >= 8.9 &&
        t.size < (settings ? settings.cellMin - settings.tolerance : 10.85) &&
        /[\p{Letter}\d]{2}/u.test(t.s),
    ),
  );
  const body13 =
    !ar &&
    body.filter(
      (t) =>
        !t.semantics?.heading &&
        !t.semantics?.list &&
        !t.semantics?.cell &&
        !t.semantics?.caption &&
        t.s.length >= 54 &&
        t.size > (settings ? settings.body + settings.tolerance : 12.65) &&
        t.size < (settings ? settings.heading2 + settings.tolerance : 13.2),
    ).length >= 2;
  const title =
    page === 1
      ? body.filter((t) => t.y > h * 0.22 && t.y < h * 0.48 && t.s.length >= 10 && t.size > 17)
      : [];
  const bigTitle = title.some(
    (t) =>
      t.size >
      (settings
        ? Math.max(settings.arabicTitle, settings.englishTitle) + settings.tolerance
        : 20.4),
  );
  const arabic = body.reduce((a, t) => a + (t.s.match(/[ء-ي]/g)?.length || 0), 0);
  const latin = body.reduce((a, t) => a + (t.s.match(/[A-Za-z]/g)?.length || 0), 0);
  return {
    page,
    footerX: center === null ? null : center * mm,
    sheetWidth: w * mm,
    letter: f?.s || null,
    offset:
      center === null ? null : Math.round(((center - w / 2) * mm + (ar ? 2.5 : -2.5)) * 100) / 100,
    margins,
    rows,
    unread,
    unreadRows,
    index,
    separator,
    intro,
    appendix,
    refs,
    small,
    body13,
    bigTitle,
    caps,
    arTables: arabicCaptions.length,
    arabic,
    latin,
    thin: body.length === 0 || !ink,
    a4: Math.abs(w * mm - 210) < 0.3 && Math.abs(h * mm - 297) < 0.3,
    hasAbstract: abstractLanguage === 'EN' || /abstract/i.test(first),
    abstractLanguage,
    abstractWords:
      words.length && words.filter((w) => w.length === 1).length < words.length / 5
        ? words.length
        : 0,
    sectionBoundary:
      index ||
      /^(?:dedication|acknowledge?ments?|tableofcontents)$/i.test(firstEn) ||
      /^(?:الإهداء|شكروتقدير|الشكروالتقدير|فهرسالمحتويات)$/.test(firstAr),
    // Keep aggregate measurements, never the student's prose.
    proseSizes: [
      ...new Set(
        body
          .filter(
            (t) =>
              !t.semantics?.heading &&
              !t.semantics?.cell &&
              !t.semantics?.list &&
              !t.semantics?.caption &&
              t.s.length >= 54 &&
              (ar ? /[ء-ي]{3}/ : /[a-z]{3}/i).test(t.s) &&
              t.size > 8 &&
              t.size < 17,
          )
          .map((t) => Math.round(t.size * 10) / 10),
      ),
    ],
    hasContent: body.length > 4,
  };
}
export async function digest(bytes) {
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), (v) => v.toString(16).padStart(2, '0')).join('');
}
// PDF.js 6 exposes point conversion. Convert both corners so CropBox offsets
// and the inverted vertical axis use the same transform as the rendered page.
export function viewportBounds(viewport, [x0, y0, x1, y1]) {
  const [x, y] = viewport.convertToViewportPoint(x0, y0);
  const [r, b] = viewport.convertToViewportPoint(x1, y1);
  return {
    top: Math.min(y, b),
    bottom: Math.max(y, b),
    left: Math.min(x, r),
    right: Math.max(x, r),
  };
}

export async function readPages(
  pdf,
  ar,
  canvas,
  progress,
  signal,
  capture = false,
  moves = [],
  collect = null,
  observe = null,
  settings = undefined,
) {
  const pages = [];
  let count = 0,
    budget = 0,
    annotations = 0;
  const check = () => {
    if (signal?.aborted) throw new Error('CANCEL');
  };
  if (pdf.numPages > 400) throw new Error('LIMIT');
  for (let n = 1; n <= pdf.numPages; n++) {
    check();
    progress(n, pdf.numPages);
    const p = await pdf.getPage(n);
    try {
      const v = p.getViewport({ scale: 1 });
      if (
        p.rotate ||
        p.userUnit !== 1 ||
        v.width < 150 ||
        v.height < 200 ||
        v.width * v.height > 1200000 ||
        v.width > 1600 ||
        v.height > 2000
      )
        throw new Error('GEOMETRY');
      const semantic = !!(observe || collect);
      const content = await p.getTextContent({ includeMarkedContent: semantic });
      const tree = semantic && p.getStructTree ? await p.getStructTree().catch(() => null) : null;
      const { raw, structure } = structuredText(content.items, tree);
      const items = raw.filter((t) => t.str?.trim()).map((t) => makeItem(t, v));
      count += items.length;
      budget += items.reduce((n, t) => n + t.s.length, 0);
      if (items.length > 16000 || count > 800000 || budget > 8000000) throw new Error('LIMIT');
      const annotationsOnPage = await p.getAnnotations({ intent: 'display' });
      const annots = annotationsOnPage.filter((t) => t.dest && t.rect);
      annotations += annots.length;
      if (annots.length > 250 || annotations > 4000) throw new Error('LIMIT');
      const links = [];
      for (const a of annots) {
        let target = null,
          anchor;
        try {
          const dest = typeof a.dest === 'string' ? await pdf.getDestination(a.dest) : a.dest;
          if (dest) {
            target = 1 + (Number.isInteger(dest[0]) ? dest[0] : await pdf.getPageIndex(dest[0]));
            anchor = dest[3];
          }
        } catch {
          target = null;
        }
        links.push({
          ...viewportBounds(v, a.rect),
          target,
          anchor,
        });
      }
      links.sort((a, b) => a.top - b.top);
      const scale = Math.min(2.5, Math.sqrt(3600000 / (v.width * v.height)));
      const viewport = p.getViewport({ scale });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
      // A mark on the reserved sheet counts even inside the footer or an annotation.
      const job = p.render({
        canvasContext: ctx,
        canvas,
        viewport,
        annotationMode: n === (settings?.reservedPage ?? 3) ? 1 : 0,
      });
      const stop = () => job.cancel();
      signal?.addEventListener('abort', stop, { once: true });
      try {
        await job.promise;
      } finally {
        signal?.removeEventListener('abort', stop);
      }
      check();
      let box,
        footer = null;
      const summary = summarize(
        items,
        links,
        v,
        n,
        ar,
        (ft) => {
          const measured = bounds(ctx, canvas.width, canvas.height, scale, ft);
          box = measured.box;
          if (ft) footer = (v.height - ft.y) * mm;
          return measured;
        },
        settings,
      );
      if (n === (settings?.reservedPage ?? 3)) summary.blank = box[2] === 0;
      // A missing text layer alone does not establish that a sheet is empty.
      if (observe && n > 1 && n <= 12 && !items.length && !annotationsOnPage.length && box[2] === 0)
        summary.emptySheet = true;
      // A verified blank third sheet has no text to extract by design.
      if (!summary.blank) collect?.(raw, n);
      if (capture && globalThis.crypto?.subtle) {
        // Compare the complete rendered ink, including the footer, after removing
        // only surrounding white space. Never keep source text in the summary.
        // Independently render the saved page back at the original origin.
        // This avoids antialiasing differences in nested Form XObjects.
        // All actual rule measurements above use the real, translated PDF.
        const move = moves.find((m) => m.page === n);
        if (move) {
          const proofJob = p.render({
            canvasContext: ctx,
            canvas,
            viewport,
            annotationMode: 0,
            transform: [1, 0, 0, 1, -move.x, -move.y],
          });
          const cancel = () => proofJob.cancel();
          signal?.addEventListener('abort', cancel, { once: true });
          try {
            await proofJob.promise;
          } finally {
            signal?.removeEventListener('abort', cancel);
          }
          check();
        }
        const [x, y, right, bottom] = box.map((v, i) => v - (move ? (i % 2 ? move.y : move.x) : 0));
        const pixels =
          right > x ? ctx.getImageData(x, y, right - x, bottom - y).data : new Uint8Array();
        const text = new globalThis.TextEncoder().encode(
          JSON.stringify([
            // Round sub-nanometre extraction noise only. Text and pixel hashes remain exact.
            raw.map((t) => [t.str, t.dir, t.width?.toFixed(8), t.height?.toFixed(8)]),
            links,
            annotationsOnPage.map((a) => [a.subtype, a.rect, a.url, a.dest]),
          ]),
        );
        summary.proof = {
          w: canvas.width,
          h: canvas.height,
          box,
          scale,
          footer,
          annotated: annotationsOnPage.length > 0,
          pixels: await digest(pixels),
          text: await digest(text),
        };
      }
      if (observe) summary.structure = structure;
      if (observe) summary.digital = observe(items, v, summary, p, raw);
      pages.push(summary);
    } finally {
      p.cleanup();
    }
  }
  canvas.width = canvas.height = 1;
  return pages;
}

export function decide(pages, ar, settings = undefined) {
  const findings = [],
    review = [];
  const add = (code, positions, title, fix, possible = false) => {
    const list = [...new Set(positions)].sort((a, b) => a - b);
    if (list.length) (possible ? review : findings).push({ code, pages: list, title, fix });
  };
  const ids = (a, fn) => a.filter(fn).map((t) => t.page);
  const arabic = pages.reduce((s, p) => s + p.arabic, 0),
    latin = pages.reduce((s, p) => s + p.latin, 0);
  const lang = ar ? 'ar' : 'en';
  const result = (stats) => ({
    lang,
    total: pages.length,
    findings,
    review,
    stats,
    verdict: findings.length ? 'fail' : review.length ? 'review' : 'pass',
  });
  const a4 = pages.filter((p) => p.a4).length;
  const stats = {
    a4,
    links: 0,
    matched: 0,
    unverified: 0,
    marginPages: 0,
    bodyPages: 0,
    captions: 0,
    offSize: 0,
    corrections: [],
    indexDetails: [],
  };
  // This physical page rule must run before early returns for unreadable text.
  const third = pages[(settings?.reservedPage ?? 3) - 1];
  if (!third) {
    stats.thirdPage = 'missing';
    add(
      'thirdMissing',
      [3],
      'الصفحة الثالثة غير موجودة',
      'أدرج صفحة فارغة بعد الصفحة الثانية في الملف المصدر، ثم صدّر الملف من جديد.',
    );
  } else if (third.blank === false) {
    stats.thirdPage = 'marked';
    add(
      'thirdMarked',
      [3],
      'الصفحة الثالثة ليست فارغة',
      'انقل ما فيها إلى الصفحة التالية. اترك الصفحة الثالثة بيضاء بلا رأس أو تذييل أو رقم، ثم حدّث الفهارس.',
    );
  } else if (third.blank === true) {
    stats.thirdPage = 'blank';
  } else {
    stats.thirdPage = 'unknown';
    add(
      'thirdUnknown',
      [3],
      'تعذّر التحقق من فراغ الصفحة الثالثة',
      'افتح الصفحة الثالثة وتأكد من خلوّها من أي علامة ظاهرة.',
      true,
    );
  }
  if (arabic + latin < 200 || (ar ? arabic < latin / 2 : latin < arabic / 2)) {
    add(
      'language',
      [1],
      'تعذّر تحديد لغة المتن أو قراءة النص',
      'تحقق من اختيار لغة الرسالة ومن وجود طبقة نص قابلة للقراءة، ثم أعد الفحص.',
      true,
    );
    return result(stats);
  }
  add(
    'paper',
    ids(pages, (t) => !t.a4),
    'حجم الورقة غير مطابق',
    'اختر A4 بمقاس 21 × 29.7 سم لجميع المقاطع.',
  );
  add(
    'cover',
    ids(pages, (t) => t.bigTitle),
    'عنوان الغلاف يتجاوز 20 نقطة',
    'طابق حجم العنوان بنموذج الغلاف المعتمد، ثم راجع النسخة المصدّرة.',
  );
  const index = pages.filter((p) => p.index);
  const last = index.at(-1)?.page || 1;
  const start = pages.find(
    (p) =>
      p.page > Math.max(last, 3) &&
      (number(p.letter) === (settings?.startAt ?? 1) ||
        p.intro ||
        p.separator ||
        p.letter === '0' ||
        number(p.letter) === 2),
  );
  if (!index.length)
    add(
      'missingIndex',
      [1],
      'تعذّر التحقق من الفهارس',
      'راجع وجود فهرس آلي بروابط داخلية وتحقق من أرقامه يدوياً.',
      true,
    );
  if (!start || pages.length < 3) {
    add(
      'body',
      [last],
      'بداية المتن غير مؤكدة',
      'راجع المقدمة وترقيمها وفواصل الفصول يدوياً.',
      true,
    );
    return result(stats);
  }
  const preliminary = pages.slice(1, index[0] ? index[0].page - 1 : start.page - 1);
  if (!ar && !preliminary.some((p) => p.arabic > 400))
    add(
      'abstractAr',
      [1],
      'لم يتأكد وجود صفحة الملخص العربي',
      'راجع ترتيب التمهيديات وتحقق من وجود صفحة مستقلة للملخص العربي.',
      true,
    );
  const early = pages
    .slice(1, start.page - 1)
    .filter((p) => p.a4 && p.margins && (p.index || p.hasAbstract));
  add(
    'prelimMargins',
    ids(
      early,
      (p) =>
        p.margins[0] < (settings?.marginLeft ?? (ar ? 30 : 35)) - 1 ||
        p.margins[1] < (settings?.marginRight ?? (ar ? 35 : 30)) - 1,
    ),
    'هوامش الفهارس أو الملخص',
    'اضبط الهامش ' +
      (ar ? 'الأيمن' : 'الأيسر') +
      ' على 35 مم والمقابل على 30 مم. راجع موضع أرقام الفهرس.',
  );
  const abs = preliminary.find((p) => p.hasAbstract);
  if (
    abs &&
    ar &&
    preliminary.includes(pages[abs.page]) &&
    pages[abs.page].latin > 250 &&
    pages[abs.page].arabic < 20
  )
    add(
      'abstractEn',
      [abs.page, abs.page + 1],
      'احتمال امتداد الملخص الإنجليزي إلى صفحتين',
      'تحقق من حدود الملخص، ثم اضبط التباعد وفاصل الصفحة ليتسع في صفحة واحدة.',
      true,
    );
  const main = pages.slice(start.page - 1);
  const end = main.find((t) => t.appendix)?.page || pages.length + 1;
  const core = main.filter((p) => p.page < end);
  const digits = main.filter((p) => p.letter);
  const consistent = digits.filter(
    (p) => number(p.letter) === p.page - start.page + (settings?.startAt ?? 1),
  ).length;
  const reliable = digits.length > 0 && consistent >= 0.85 * digits.length;
  const declared =
    start.intro && number(start.letter) === (settings?.startAt ?? 1)
      ? start
      : main.find((t) => !t.separator && t.hasContent);
  if (!reliable && declared?.intro)
    add(
      'introReview',
      [declared.page],
      'رقم بداية المقدمة غير موثوق',
      'تحقق بصرياً من بدء المقدمة بالرقم 1 بعد فاصل الفصل.',
      true,
    );
  if (!reliable)
    add(
      'digits',
      digits.length ? digits.map((t) => t.page) : [start.page],
      'ترميز الترقيم غير موثوق',
      'قارن أرقام التذييل بصرياً بالفهرس وتأكد من أن المقدمة تبدأ بالرقم 1. لا تغيّر رقماً اعتماداً على النص المستخرج وحده.',
      true,
    );
  if (reliable) {
    add(
      'sequence',
      ids(
        main,
        (t) => !t.separator && number(t.letter) !== t.page - start.page + (settings?.startAt ?? 1),
      ),
      'تسلسل الترقيم يحتاج إلى تدقيق',
      'راجع فواصل المقاطع والأرقام المطبوعة، وحافظ على استمرار الترقيم.',
      true,
    );
    if (
      declared?.intro &&
      number(declared.letter) > 1 &&
      start.separator &&
      !start.letter &&
      !start.intro
    )
      add(
        'intro',
        [declared.page],
        'ترقيم المقدمة يبدأ بعد 1',
        'ابدأ مقطع المقدمة بالرقم 1 مع إخفاء الترقيم على الفاصل.',
      );
  }
  const printedFront = pages.slice(1, start.page - 1).filter((p) => p.page !== 3);
  if (!ar) {
    const roman = (n) => ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'][n % 10];
    const sequence = printedFront.map((p) => p.letter);
    // Limit inference to an unbroken, upper-case printed run starting at I.
    stats.frontComplete =
      sequence.length >= 2 &&
      sequence.length < 40 &&
      sequence.every((x, i) => x === 'X'.repeat(Math.floor((i + 1) / 10)) + roman(i + 1));
  }
  if (ar) {
    const front = pages.slice(1, start.page - 1).filter((t) => /^[أ-ي]$/.test(t.letter));
    // The unprinted sheet can be counted or skipped in preliminary numbering.
    const countsBlank =
      third?.blank && front[0]?.page === 2 && front[1]?.page === 4 && front[1].letter === 'ت';
    stats.frontComplete =
      front.length === printedFront.length &&
      front.length > 2 &&
      front.length <= 27 &&
      front[0].letter === 'أ';
    if (front.length > 2 && front[0].letter === 'أ')
      add(
        'letters',
        ids(
          front,
          (p, i) =>
            i < 28 &&
            p.letter !==
              (settings?.alphabet ?? 'أبتثجحخدذرزسشصضطظعغفقكلمنهوي')[
                i + (countsBlank && i > 0 ? 1 : 0)
              ],
        ),
        'تسلسل حروف التمهيديات',
        'استخدم الترتيب أ، ب، ت، ث، ج، ح وفق القالب، ثم حدّث فهرس المحتويات.',
      );
    add(
      'separator',
      ids(main, (p) => p.separator && number(p.letter)),
      'رقم ظاهر على فاصل',
      'راجع الفاصل المستقل وأخفِ رقم الصفحة إن كان فاصل فصل. أبقِ تسلسل بقية الصفحات.',
      true,
    );
  }
  add(
    'scan',
    ids(pages, (t) => t.page !== 3 && t.thin && !t.separator),
    'صفحة تحتاج إلى مراجعة بصرية',
    'تحقق من الصفحات المصوّرة أو التي لا يظهر فيها سوى التذييل. لا تحذف صفحة آلياً.',
    true,
  );
  const limits = settings?.margins ?? (ar ? [30, 35, 30, 30] : [35, 30, 30, 30]);
  const sides = ['الأيسر', 'الأيمن', 'العلوي', 'السفلي'];
  const within = core.filter((t) => t.a4 && !t.thin && !t.separator && t.margins);
  stats.bodyPages = core.length;
  stats.measured = within.length;
  stats.eligible = core.filter((p) => !p.separator).length;
  stats.numbered =
    reliable &&
    declared?.intro &&
    number(declared.letter) === (settings?.startAt ?? 1) &&
    main.every(
      (t) =>
        (t.separator && !t.letter) ||
        number(t.letter) === t.page - start.page + (settings?.startAt ?? 1),
    );
  stats.centered =
    digits.length > 0 &&
    main.filter((p) => !p.separator).every((p) => p.letter && Number.isFinite(p.offset));
  stats.start = start.page;
  stats.end = end;
  stats.tableSizes = capsFor('table ');
  stats.figureSizes = capsFor('figure ');
  function capsFor(kind) {
    return core
      .filter((p) =>
        p.caps.some(
          (c) =>
            c.id.startsWith(kind) &&
            Math.abs(c.size - (settings?.caption ?? 12)) > (settings?.tolerance ?? 0.15),
        ),
      )
      .map((p) => p.page);
  }
  const refs = core.find((p) => p.refs)?.page ?? Infinity;
  const affected = new Set(),
    borderline = new Set();
  for (let i = 0; i < 4; i++) {
    const bad = ids(within, (p) => {
      const gap = limits[i] - p.margins[i];
      if (
        p.page >= refs &&
        gap > (settings?.marginTolerance ?? 0.65) - 0.15 &&
        gap <= (settings?.marginTolerance ?? 0.65) + 0.2
      ) {
        borderline.add(p.page);
        return false;
      }
      return gap > (settings?.marginTolerance ?? 0.65);
    });
    bad.forEach((n) => affected.add(n));
    add(
      'inset' + i,
      bad,
      'تجاوز الهامش ' + sides[i],
      'اترك ' +
        limits[i] +
        ' مم من حافة الورقة. ' +
        (i < 2
          ? 'اضبط إزاحة الفقرات وعرض الجداول والأشكال ضمن 14.5 سم.'
          : 'راجع مواضع النص والحواشي وفواصل الصفحات.'),
    );
  }
  stats.marginPages = affected.size;
  add(
    'borderline',
    [...borderline].filter((n) => !affected.has(n)),
    'هوامش قريبة من الحد في المراجع',
    'قِس الإزاحة في الملف المصدر، فقد يختلف موضع حافة الحرف باختلاف العرض.',
    true,
  );
  add(
    'appendix',
    ids(
      main,
      (t) =>
        t.page >= end &&
        t.margins?.some((x, i) => x < limits[i] - (settings?.marginTolerance ?? 0.65)),
    ),
    'هوامش الملاحق',
    'راجع حدود النماذج الأصلية ومتطلبات الكلية قبل تغيير حجمها.',
    true,
  );
  const tolerance = settings?.footerTolerance ?? 3.2;
  const offsets = pages
    .map((p) => {
      if (!settings || p.footerX === null || p.footerX === undefined) return p;
      const left = settings.marginLeft,
        right = p.sheetWidth - settings.marginRight;
      const goal =
        settings.numberAlignment === 'LEFT'
          ? left
          : settings.numberAlignment === 'RIGHT'
            ? right
            : (left + right) / 2;
      return { ...p, offset: p.footerX - goal };
    })
    .filter((t) => t.offset !== null && Math.abs(t.offset) > (tolerance * 1.4) / 3.2);
  add(
    'footer',
    ids(offsets, (t) => Math.abs(t.offset) > tolerance),
    'ترقيم خارج وسط المتن',
    'وسّط الأرقام داخل مساحة الكتابة وراجع المسافات البادئة في تذييل كل مقطع.',
  );
  add(
    'nearFooter',
    ids(offsets, (t) => Math.abs(t.offset) <= tolerance),
    'موضع التذييل',
    'قارن مركز الأرقام بمركز مساحة المتن بعد ضبط الهوامش.',
    true,
  );
  const caps = core.flatMap((p) => p.caps.map((c) => ({ ...c, page: p.page })));
  stats.captions = caps.length + core.reduce((s, p) => s + p.arTables, 0);
  const occurrences = new Map();
  for (const c of caps) occurrences.set(c.id, (occurrences.get(c.id) || 0) + 1);
  const wrong = caps.filter(
    (c) => Math.abs(c.size - (settings?.caption ?? 12)) > (settings?.tolerance ?? 0.15),
  );
  stats.offSize = wrong.length;
  add(
    'captions',
    wrong.map((t) => t.page),
    'حجم ' + wrong.length + ' من تسميات الجداول والأشكال',
    'وحّد حجم التسمية على 12 نقطة. ضع عنوان الجدول أعلاه وتسمية الشكل أسفله.',
  );
  add(
    'table',
    ids(core, (p) => p.small),
    'حروف صغيرة قرب عنوان جدول',
    'تأكد من أنها داخل الخلايا وليست أسساً أو حواشي. الحد الأدنى لخط الخلايا العربية 11 نقطة.',
    true,
  );
  add(
    'body13',
    ids(core, (p) => p.body13),
    'خط فقرات المتن يقارب 13 نقطة',
    'اضبط نص المتن الإنجليزي على Times New Roman بحجم 12، واستثنِ العناوين والجداول.',
  );
  const tables =
    settings?.tableSequence === false ? [] : caps.filter((c) => c.id.startsWith('table '));
  const chapter = (c) => c.id.split(' ')[1].split('.')[0];
  add(
    'chapter',
    tables
      .filter(
        (c, i) =>
          i > 0 &&
          i < tables.length - 1 &&
          chapter(c) !== chapter(tables[i - 1]) &&
          chapter(tables[i - 1]) === chapter(tables[i + 1]),
      )
      .map((c) => c.page),
    'تسلسل أرقام الجداول',
    'راجع رقم الفصل في التسمية بين الجدولين المحيطين بها، ثم حدّث قائمة الجداول.',
    true,
  );
  const mismatches = [],
    unknown = [],
    conflicts = [];
  function detail(p, row, reason) {
    const dst = pages[row.target - 1];
    stats.indexDetails.push({
      source: p.page,
      linkNo: row.linkNo,
      top: row.top,
      bottom: row.bottom,
      printed: row.printed || null,
      target: dst?.page || null,
      footer: dst?.letter || null,
      reason,
    });
  }
  for (const p of index) {
    for (const row of p.unreadRows || []) detail(p, row, 'entry');
    stats.unverified += p.unread;
    if (p.unread || !p.rows.length) unknown.push(p.page);
    for (const row of p.rows) {
      stats.links++;
      const dst = pages[row.target - 1];
      if (!dst || (!reliable && /\d/.test(row.printed)) || !dst.letter) {
        stats.unverified++;
        detail(p, row, !dst ? 'link' : !dst.letter ? 'footer' : 'numbering');
        unknown.push(p.page);
        continue;
      }
      if (row.printed === dst.letter) {
        stats.matched++;
        continue;
      }
      detail(p, row, 'conflict');
      if (row.id && occurrences.get(row.id) === 1 && dst.caps.some((c) => c.id === row.id)) {
        mismatches.push(p.page);
        stats.corrections.push({ id: row.id, printed: row.printed, correct: dst.letter });
      } else {
        conflicts.push(p.page);
        stats.corrections.push({ index: p.page, printed: row.printed, target: dst.letter });
      }
    }
  }
  add(
    'mismatch',
    mismatches,
    'أرقام غير مطابقة في الفهرس (' + mismatches.length + ')',
    'حدّث الفهرس كاملاً بعد تثبيت توزيع الصفحات. طابق كل رقم مع تذييل الصفحة التي تحمل التسمية.',
  );
  add(
    'links',
    conflicts,
    'اختلاف بين رقم الفهرس ووجهة الرابط',
    'افتح الرابط وحدد موضع العنوان، ثم صحّح الوجهة أو الرقم وحدّث الفهرس.',
  );
  add(
    'unread',
    unknown,
    'مداخل لم يثبت تطابقها',
    'راجع تفاصيل الرابط ورقم الوجهة. تعذّر التحقق وحده لا يُعدّ خطأً في الرسالة.',
    true,
  );
  if (core.some((p) => !p.thin && !p.separator && p.arabic + p.latin < 15 && !p.caps.length))
    add(
      'image',
      ids(core, (p) => !p.thin && !p.separator && p.arabic + p.latin < 15 && !p.caps.length),
      'نص محدود أو صفحة مصوّرة',
      'تحقق من قياسات الصفحة بصرياً.',
      true,
    );
  if (!within.length || !stats.links || !stats.matched)
    add(
      'coverage',
      [start.page],
      'قياسات غير مكتملة',
      'راجع الهوامش والفهارس قبل إصدار أي حكم بالمطابقة.',
      true,
    );
  return result(stats);
}
