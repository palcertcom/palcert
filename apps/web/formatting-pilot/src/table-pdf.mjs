import { imagePDF } from './pdf.mjs';

// Print exactly the same ordered rows as the interactive view. A long note
// continues under a repeated column header, keeping its original row number.
export async function tablePDF(model) {
  const { ar, items, columns } = model;
  const canvas = globalThis.document.createElement('canvas');
  const W = (canvas.width = 1240),
    H = (canvas.height = 1754);
  const ctx = canvas.getContext('2d', { alpha: false });
  const font = (size = 22, bold = false) => {
    ctx.font = (bold ? '700 ' : '400 ') + size + 'px Cairo, sans-serif';
  };
  await Promise.all(
    [400, 700].map((weight) =>
      globalThis.document.fonts.load(weight + ' 22px Cairo', 'مطابق Report'),
    ),
  );
  await globalThis.document.fonts.ready;
  const widths = [98, 300, 104, 142, 508],
    images = [];
  const ink = '#162f40',
    gold = '#a87820',
    teal = '#146854';
  let y;
  const rect = (x, y, w, h, c) => {
    ctx.fillStyle = c;
    ctx.fillRect(x, y, w, h);
  };
  function text(s, x, y, w, size = 22, c = ink, bold = false, center = false) {
    font(size, bold);
    ctx.direction = ar ? 'rtl' : 'ltr';
    ctx.textAlign = center ? 'center' : ar ? 'right' : 'left';
    ctx.fillStyle = c;
    ctx.fillText(s, center ? x + w / 2 : ar ? x + w : x, y, w);
  }
  function wrap(s, w) {
    font();
    const lines = [];
    let line = '';
    for (const word of s.split(/\s+/u)) {
      if (ctx.measureText(line + ' ' + word).width > w && line) {
        lines.push(line);
        line = '';
      }
      if (ctx.measureText(word).width > w) {
        for (const ch of word) {
          if (ctx.measureText(line + ch).width > w) {
            lines.push(line);
            line = '';
          }
          line += ch;
        }
      } else line += (line ? ' ' : '') + word;
    }
    if (line) lines.push(line);
    return lines;
  }
  function cells(h, fill, draw) {
    let x = ar ? W - 44 : 44;
    widths.forEach((w, i) => {
      if (ar) x -= w;
      rect(x, y, w, h, '#cbd7db');
      rect(x + 1, y + 1, w - 2, h - 2, fill);
      draw(i, x, w);
      if (!ar) x += w;
    });
    y += h;
  }
  function begin(review = false) {
    rect(0, 0, W, H, 'white');
    rect(44, 38, W - 88, 6, gold);
    text(model.title, ar ? 388 : 44, 98, 808, 35, ink, true);
    text('PalCert', ar ? 44 : 936, 98, 260, 34, teal, true, true);
    text(model.name + '   •   ' + model.date, 44, 145, W - 88, 24, ink, true);
    text(model.standard, 44, 187, W - 88, 21);
    rect(44, 208, W - 88, 105, model.passed ? '#e8f3f0' : '#fdf1ec');
    text(model.verdict, 56, 251, W - 112, 32, model.passed ? teal : '#952d20', true, true);
    text(model.summary, 56, 295, W - 112, 22, ink, true, true);
    y = 330;
    if (model.reportDigest) {
      const label = ar ? 'بصمة التقرير الفني' : 'Technical report digest';
      text(label + '   SHA-256  ' + model.reportDigest, 44, 350, W - 88, 19, ink, false, true);
      y = 372;
    }
    if (review) {
      rect(44, y, W - 88, 58, ink);
      text(
        ar ? 'مراجعة المؤسسة خارج نتيجة PDF' : 'Institutional review outside the PDF score',
        56,
        y + 38,
        W - 112,
        22,
        'white',
        true,
      );
      y += 58;
      return;
    }
    cells(58, ink, (i, x, w) => text(columns[i], x + 4, y + 39, w - 8, 21, 'white', true, true));
  }
  async function end() {
    if (images.length >= 200) throw Error('REPORT_LIMIT');
    rect(44, H - 107, W - 88, 2, gold);
    text(model.scope, 44, H - 67, W - 88, 19);
    text(
      [model.source, model.id, images.length + 1].filter(Boolean).join('   •   '),
      44,
      H - 27,
      W - 88,
      18,
      ink,
      false,
      true,
    );
    const jpg = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!jpg) throw Error('JPEG');
    images.push({ data: new Uint8Array(await jpg.arrayBuffer()), width: W, height: H });
  }
  begin();
  for (const r of items) {
    const title = wrap(r.title, widths[1] - 26),
      note = wrap(r.note, widths[4] - 26);
    let count = Math.max(1, title.length, note.length),
      first = true;
    while (count) {
      if (y + Math.min(count, 30) * 36 + 20 > H - 123 && y > 388) {
        await end();
        begin();
      }
      const n = Math.min(count, Math.floor((H - 123 - y - 20) / 36));
      const h = 36 * n + 20;
      cells(h, r.serial % 2 ? '#f5f8f9' : 'white', (i, x, w) => {
        if (i === 0) text(String(r.serial), x, y + h / 2 + 8, w, 22, ink, true, true);
        if (i === 1 || i === 4)
          (i === 1 ? title : note)
            .splice(0, n)
            .forEach((line, j) => text(line, x + 12, y + 35 + 36 * j, w - 24));
        if (first && ((i === 2 && r.state === 'pass') || (i === 3 && r.state === 'fail'))) {
          const a = x + w / 2,
            b = y + h / 2;
          ctx.strokeStyle = i === 2 ? teal : '#a33229';
          ctx.lineWidth = 5;
          ctx.beginPath();
          ctx.moveTo(a - 13, b);
          ctx.lineTo(a - 4, b + 9);
          ctx.lineTo(a + 14, b - 10);
          ctx.stroke();
        }
      });
      first = false;
      count -= n;
    }
  }
  if (model.external?.length) {
    const heading = ar
      ? 'مراجعة المؤسسة خارج نتيجة PDF'
      : 'Institutional review outside the PDF score';
    if (y + 155 > H - 123) {
      await end();
      begin(true);
    } else {
      y += 14;
      rect(44, y, W - 88, 58, ink);
      text(heading, 56, y + 38, W - 112, 22, 'white', true);
      y += 58;
    }
    for (const entry of model.external) {
      for (const line of wrap('• ' + entry, W - 130)) {
        if (y + 40 > H - 123) {
          await end();
          begin(true);
        }
        text(line, 60, y + 30, W - 120);
        y += 36;
      }
      y += 10;
    }
  }
  await end();
  canvas.width = canvas.height = 0;
  return imagePDF(images);
}
