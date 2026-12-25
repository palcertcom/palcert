import { imagePDF } from './pdf.mjs';
export const verdicts = {
  fail: 'لم تجتز الرسالة فحص التنسيق',
  review: 'يحتاج التنسيق إلى مراجعة بشرية',
  pass: 'اجتازت الرسالة فحوص التنسيق المنفّذة',
};
export const scope = 'الفحص للتنسيق فقط. لا يقيّم المحتوى ولا يُعدّ اعتماداً نهائياً للرسالة.';
export function ranges(list) {
  const runs = [];
  for (const n of list) {
    const last = runs.at(-1);
    if (last && last[1] + 1 === n) last[1] = n;
    else runs.push([n, n]);
  }
  return runs.map(([a, b]) => (a === b ? String(a) : a + '–' + b)).join('، ');
}
export const metrics = ({ stats: s, total }) =>
  [
    [s.marginPages + ' / ' + s.bodyPages, 'صفحات بتجاوزات في المتن والمراجع'],
    [s.matched + ' / ' + s.links, 'مداخل فهرس متطابقة من المقروءة'],
    [s.a4 + ' / ' + total, 'صفحات بمقاس A4'],
  ].map(([n, label]) => [n.endsWith('/ 0') ? 'غير متاح' : n, label]);
export const status = (r) =>
  (r.engine
    ? 'فئات أخطاء المحرك ' + r.engine.rows.length + ' • فئات أخطاء المتصفح '
    : 'فئات الأخطاء المؤكدة ') +
  r.findings.length +
  '  •  بنود المراجعة البشرية ' +
  r.review.length +
  (r.stats.thirdPage === 'blank' ? '  •  الصفحة الثالثة فارغة' : '');
export const corrections = (r) =>
  r.stats.corrections.map((c) =>
    c.id
      ? c.id + '  :  ' + c.printed + ' → ' + c.correct
      : 'PDF ' + c.index + '  :  ' + c.printed + ' ≠ ' + c.target,
  );
export const guide = 'https://research.iugaza.edu.ps/قوالب-وطرق-التوثيق-المعتمدة/';
// Both formats share the same paginated A4 renderer. A stored determination
// and supplementary layout observations always have separate headings.
export async function renderReport(r, name, date, figures = [], account = null) {
  const pages = account ? await renderPages(account, account.name, account.date, []) : [];
  pages.push(...(await renderPages(r, name, date, figures, pages.length)));
  const a = r.references;
  if (a) {
    const section = {
      audit: true,
      verdict: a.findings?.length ? 'fail' : 'review',
      subtitle:
        (a.linked === undefined ? 'قائمة المراجع • ' : 'المراجع والاستشهادات • ') + a.profile,
      headline: a.unavailable ? 'لم يكتمل تدقيق المراجع' : 'نتيجة تدقيق المراجع الجزئي',
      summary: a.summary,
      metrics: a.unavailable
        ? []
        : a.linked !== undefined
          ? [
              [String(a.entries), 'مراجع مقروءة'],
              [String(a.linked), 'مراجع مرتبطة مبدئيًا'],
              [a.matches + ' / ' + a.checked, 'روابط محتملة من المقروء'],
            ]
          : [
              [String(a.entries), 'مراجع مقروءة'],
              [String(a.findings.length), 'مخالفات'],
              [String(a.review.length), 'ملاحظات'],
            ],
      findings: a.findings ?? [],
      review: a.review ?? [],
      details: a.details ?? [],
      stats: { corrections: [] },
      note: 'يقتصر التدقيق على العناصر المقروءة ولا يثبت صحة المصادر أو المطابقة الكاملة.',
      footer: 'PalCert • تدقيق المراجع',
    };
    pages.push(...(await renderPages(section, name, date, [], pages.length)));
  }
  return imagePDF(pages);
}
async function renderPages(r, name, date, figures, offset = 0) {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = 1684;
  canvas.height = 2382;
  const ctx = canvas.getContext('2d', { alpha: false });
  ctx.scale(2, 2);
  const navy = '#17374b',
    green = '#007568',
    gray = '#476474',
    line = '#cfdddf',
    paper = '#fff';
  const [accent, pale] = {
    fail: ['#aa341d', '#fff0e9'],
    review: ['#855313', '#fff5d9'],
    pass: [green, '#eaf8f4'],
  }[r.verdict];
  const images = [];
  let y = 0;
  const rect = (x, t, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, t, w, h);
  };
  const font = (sz, bold) => {
    ctx.font = (bold ? 'bold ' : '') + sz + 'px Arial, sans-serif';
  };
  function write(
    s,
    x,
    t,
    sz = 16,
    bold = false,
    c = navy,
    align = 'right',
    width = 715,
    dir = 'rtl',
  ) {
    font(sz, bold);
    ctx.textAlign = align;
    ctx.direction = dir;
    ctx.fillStyle = c;
    ctx.fillText(s, x, t, width);
  }
  function wrap(s, w, sz, b) {
    font(sz, b);
    const rows = [];
    let pending = '';
    for (const token of s.split(/\s+/).flatMap((word) => {
      if (ctx.measureText(word).width <= w) return [word];
      return word.match(/.{1,12}/gu) ?? [];
    })) {
      const next = pending ? pending + ' ' + token : token;
      if (pending && ctx.measureText(next).width > w) {
        rows.push(pending);
        pending = token;
      } else pending = next;
    }
    if (pending) rows.push(pending);
    return rows;
  }
  function header() {
    rect(0, 0, 842, 1191, paper);
    rect(0, 0, 842, 7, navy);
    write('PalCert', 54, 63, 27, true, green, 'left', 140, 'ltr');
    write(name, 788, 45, 18, true, navy, 'right', 530);
    write(
      r.subtitle ??
        (r.lang === 'ar' ? 'الرسالة العربية' : 'الرسالة الإنجليزية') +
          '   |   ' +
          r.total +
          ' صفحة   |   تقرير تجريبي',
      788,
      70,
      15,
      false,
      gray,
    );
    y = 89;
  }
  async function finish() {
    rect(54, 1122, 734, 1, line);
    if (offset + images.length >= 150) throw new Error('REPORT_LIMIT');
    write(
      r.footer ?? 'قوالب الجامعة الإسلامية بغزة  •  research.iugaza.edu.ps',
      788,
      1153,
      14,
      false,
      green,
      'right',
      505,
    );
    write(
      date + '    |    ' + (offset + images.length + 1),
      54,
      1153,
      14,
      false,
      gray,
      'left',
      210,
      'ltr',
    );
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.94));
    if (!blob) throw new Error('EXPORT');
    images.push({
      data: new Uint8Array(await blob.arrayBuffer()),
      width: canvas.width,
      height: canvas.height,
    });
  }
  async function room(h) {
    if (y + h <= 1105) return false;
    await finish();
    header();
    return true;
  }
  function heading(title) {
    write(title, 788, y + 25, 20, true);
    y += 38;
  }
  function tableHead(title, isReview) {
    heading(title);
    rect(54, y, 734, 38, isReview ? gray : navy);
    const links = title === 'تفاصيل الربط بالمراجع';
    write(
      links ? 'تاريخ المدخل' : isReview ? 'موضع المراجعة' : 'الخطأ',
      775,
      y + 26,
      16,
      true,
      paper,
    );
    write(r.account || r.audit ? 'الموضع' : 'صفحات PDF', 580, y + 26, 16, true, paper);
    write(
      links ? 'مواضع الاستشهاد المحتملة' : isReview ? 'طريقة التحقق' : 'طريقة التصحيح',
      405,
      y + 26,
      16,
      true,
      paper,
    );
    y += 38;
  }
  async function table(rows, title, isReview) {
    if (!rows.length) return;
    let first = true;
    for (const row of rows) {
      const cells = [
        wrap(row.title, 169, 16, true),
        wrap(row.location ?? ranges(row.pages), 148, 15, false),
        wrap(row.fix, 335, 16, false),
      ];
      // Split long location lists and guidance instead of clipping them.
      for (let start = 0; start < Math.max(...cells.map((a) => a.length)); start += 38) {
        const part = cells.map((a) => a.slice(start, start + 38));
        const h = Math.max(...part.map((a) => a.length)) * 22 + 14;
        if ((await room(h + (first ? 76 : 0))) || first) tableHead(title, isReview);
        first = false;
        rect(54, y, 734, h, line);
        rect(55, y, 732, h - 1, rows.indexOf(row) % 2 ? '#f2f7f7' : paper);
        for (const x of [420, 595]) rect(x, y, 1, h, line);
        part.forEach((lines, i) =>
          lines.forEach((t, j) =>
            write(
              t,
              [775, 580, 405][i],
              y + 22 + j * 22,
              i === 1 ? 15 : 16,
              i === 0,
              navy,
              'right',
              [169, 148, 335][i],
              i === 1 ? 'ltr' : 'rtl',
            ),
          ),
        );
        y += h;
      }
    }
    y += 10;
  }
  header();
  rect(54, y, 734, 94, pale);
  rect(782, y, 6, 94, accent);
  write(r.headline ?? verdicts[r.verdict], 760, y + 38, 27, true, accent);
  write(r.summary ?? status(r), 760, y + 72, 17);
  y += 105;
  if (r.account) {
    write(r.standard, 788, y + 22, 17, true, navy, 'right', 730);
    if (r.profile) {
      y += 32;
      write(
        r.profile + ' • المتطلبات المعلنة لا تثبت مطابقة كل مرجع. راجع القواعد المقاسة.',
        788,
        y + 22,
        15,
        false,
        gray,
        'right',
        730,
      );
    }
    y += 42;
  }
  if (r.engine) {
    await room(85);
    write(r.engine.summary, 788, y + 26, 16, true, green);
    write(r.engine.policy, 788, y + 55, 16);
    y += 78;
    await table(r.engine.rows, 'مخالفات المحرك • قد تتكرر في فحص المتصفح', false);
  }
  const inset = r.account ? [] : r.findings.filter((t) => t.code.startsWith('inset'));
  const condensed = r.findings.filter((t) => !t.code.startsWith('inset'));
  if (inset.length > 1) {
    const side = r.lang === 'ar' ? 'الأيمن' : 'الأيسر';
    condensed.unshift({
      title: 'تجاوز الهوامش في ' + r.stats.marginPages + ' صفحة',
      pages: [...new Set(inset.flatMap((t) => t.pages))].sort((a, b) => a - b),
      fix:
        'اضبط الهامش ' +
        side +
        ' على 35 مم والباقي على 30 مم. راجع كل جهة في جدول الشاشة قبل إعادة الفحص.',
    });
  }
  await table(
    inset.length > 1 ? condensed : r.findings,
    r.engine ? 'مخالفات المتصفح' : 'الأخطاء وطريقة تصحيحها',
    false,
  );
  await room(152);
  heading(r.engine ? 'إحصاءات المتصفح' : 'الملخص الإحصائي');
  rect(54, y, 734, 88, '#ecf5f4');
  (r.metrics ?? metrics(r)).forEach(([n, s], i) => {
    const x = 666 - i * 245;
    write(n, x, y + 37, 23, true, green, 'center', 220, 'ltr');
    write(s, x, y + 67, 14, false, navy, 'center', 225);
  });
  y += 100;
  await table(
    r.review,
    r.account || r.audit ? 'بنود تحتاج إلى تحقق' : 'ملاحظات للمراجعة البشرية',
    true,
  );
  if (r.audit) await table(r.details, 'تفاصيل الربط بالمراجع', true);
  const checks = r.stats.indexDetails || [];
  if (checks.length) {
    await table(
      checks.slice(0, 40).map((d) => ({
        pages: [d.source],
        title: 'الرابط ' + d.linkNo + ' من أعلى الصفحة',
        fix: indexLabel(d) + ' — ' + reasonText(d),
      })),
      'تفاصيل روابط الفهرس' + (checks.length > 40 ? ' (أول 40 رابطًا، والبقية على الشاشة)' : ''),
      true,
    );
  }
  const details = corrections(r);
  if (details.length) {
    await room(95);
    heading('الفهرس  •  السهم للتصحيح وعلامة ≠ لاختلاف يحتاج إلى تحقق');
    for (let i = 0; i < details.length; i += 3) {
      await room(31);
      details
        .slice(i, i + 3)
        .forEach((s, j) => write(s, 55 + j * 244, y + 20, 15, false, gray, 'left', 236, 'ltr'));
      y += 31;
    }
  }
  for (const figure of figures) {
    if (figure.width < 2 || figure.height < 2) throw new Error('MISSING_PREVIEW');
    const scale = Math.min(730 / figure.width, 785 / figure.height);
    const h = figure.height * scale;
    await room(h + 62);
    heading(figure.getAttribute('aria-label') || 'معاينة الفهرس');
    ctx.drawImage(figure, 421 - (figure.width * scale) / 2, y, figure.width * scale, h);
    y += h + 18;
  }
  if (r.account) {
    await room(85);
    write('معرّف الفحص  •  ' + r.id, 788, y + 22, 14);
    write('بصمة التقرير الأصلي', 788, y + 48, 14, false, gray, 'right', 155);
    write(r.hash, 54, y + 48, 13, false, gray, 'left', 560, 'ltr');
    y += 65;
  }
  await room(70);
  write(
    r.note ?? 'المواضع حسب ترتيب صفحات ملف PDF. حدّث الفهارس بعد التصحيح وأعد الفحص.',
    788,
    y + 28,
    15,
  );
  write(scope, 788, y + 60, 16, true, green);
  await finish();
  canvas.width = 1;
  return images;
}

export const reasonText = (d) =>
  ({
    entry: 'تعذّرت قراءة الرقم في سطر الفهرس.',
    link: 'تعذّر تحديد وجهة الرابط الداخلي.',
    footer: 'لم يُقرأ رقم في تذييل الوجهة. قد يكون مخفيًا أو غير قابل للاستخراج.',
    numbering: 'لم يثبت تسلسل الأرقام بما يكفي للمطابقة.',
    conflict: 'الرقم المقروء في الفهرس يختلف عن تذييل الوجهة.',
  })[d.reason];
export function indexLabel(d) {
  return (
    'رقم الفهرس ' +
    (d.printed || 'غير مقروء') +
    ' • ' +
    (d.target ? 'وجهة الرابط في ملف PDF هي الصفحة ' + d.target : 'وجهة غير محددة') +
    (d.footer ? ' • التذييل ' + d.footer : '')
  );
}
