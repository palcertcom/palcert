import { getDocument, GlobalWorkerOptions } from './pdf.min.mjs';
import { readPages, decide } from './analyze.mjs';
import { example } from './pdf.mjs';
import { verdicts, metrics, ranges, status, corrections, guide, renderReport } from './report.mjs';
GlobalWorkerOptions.workerSrc = new globalThis.URL('./pdf.worker.min.mjs', import.meta.url).href;
const doc = globalThis.document;
const el = (id) => doc.getElementById(id);
const text = (id, s) => {
  el(id).textContent = s;
};
const node = (tag, t, parent) => {
  const v = doc.createElement(tag);
  v.textContent = t;
  parent.append(v);
  return v;
};
let current = null,
  active = null,
  output = null;
el('guide').href = guide;
function screen(id) {
  for (const k of ['busy', 'entry', 'result']) el(k).hidden = k !== id;
}
function error(message = '') {
  el('error').hidden = !message;
  text('error', message);
}
function choose(f) {
  current = null;
  error();
  el('file').value = '';
  el('run').disabled = true;
  text('filename', 'اختر ملف PDF أو اسحبه إلى هنا');
  text('size', 'حتى 50 ميغابايت و400 صفحة');
  if (!f) return;
  if (!/\.pdf$/i.test(f.name) || !f.size || f.size > 50 * 1024 * 1024) {
    error('اختر ملف PDF صالحاً لا يتجاوز 50 ميغابايت.');
    return;
  }
  current = f;
  el('run').disabled = false;
  text('filename', f.name);
  text('size', (f.size / 1048576).toFixed(2) + ' MB • اضغط لاختيار ملف آخر');
}
el('drop').onclick = () => el('file').click();
el('file').onchange = (e) => choose(e.target.files[0]);
el('drop').ondragover = (e) => {
  e.preventDefault();
  el('drop').classList.add('over');
};
el('drop').ondragleave = () => el('drop').classList.remove('over');
el('drop').ondrop = (e) => {
  e.preventDefault();
  el('drop').ondragleave();
  choose(e.dataTransfer.files[0]);
};
function show(r, name, date) {
  const box = el('details');
  box.replaceChildren();
  text(
    'info',
    name + '  •  ' + (r.lang === 'ar' ? 'العربية' : 'الإنجليزية') + '  •  ' + r.total + ' صفحة',
  );
  el('verdict').className = r.verdict;
  text('headline', verdicts[r.verdict]);
  text('status', status(r));
  const table = (rows, review) => {
    if (!rows.length) return;
    node('h2', review ? 'ملاحظات للمراجعة البشرية' : 'الأخطاء وطريقة تصحيحها', box);
    const t = node('table', '', box);
    const header = t.createTHead().insertRow();
    for (const s of [
      review ? 'البند' : 'الخطأ',
      'صفحات PDF',
      review ? 'طريقة التحقق' : 'طريقة التصحيح',
    ])
      node('th', s, header);
    const body = t.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      node('td', row.title, tr);
      node('td', ranges(row.pages), tr).dir = 'ltr';
      node('td', row.fix, tr);
    }
  };
  table(r.findings, false);
  node('h2', 'الملخص الإحصائي', box);
  const m = node('div', '', box);
  m.className = 'metrics';
  for (const [n, s] of metrics(r)) {
    const div = node('div', '', m);
    node('b', n, div).dir = 'ltr';
    node('span', s, div);
  }
  table(r.review, true);
  if (r.stats.corrections.length) {
    node('h2', 'أرقام الفهرس المقترحة (→) والاختلافات للمراجعة (≠)', box);
    node('p', corrections(r).join('   |   '), box).dir = 'ltr';
  }
  node(
    'p',
    'المواضع حسب ترتيب الصفحات في ملف PDF. راجع توزيع الصفحات وحدّث الفهارس بعد التصحيح.',
    box,
  );
  output = { r, name, date };
  screen('result');
  el('verdict').focus();
}
async function detect(pdf) {
  let ar = 0,
    en = 0;
  for (const n of new Set([
    1,
    2,
    3,
    Math.ceil(pdf.numPages * 0.33),
    Math.ceil(pdf.numPages * 0.54),
    Math.ceil(pdf.numPages * 0.72),
  ])) {
    if (n > pdf.numPages) continue;
    const page = await pdf.getPage(n);
    for (const t of (await page.getTextContent()).items) {
      if (!t.str) continue;
      const s = t.str.normalize('NFKC');
      ar += (s.match(/[ء-ي]/g) || []).length;
      en += (s.match(/[a-z]/gi) || []).length;
    }
    page.cleanup();
  }
  return ar > en;
}
async function run(file, demo = false) {
  if (!file || active) return;
  const ctl = new globalThis.AbortController();
  active = ctl;
  error();
  screen('busy');
  el('meter').value = 0;
  text('step', 'فتح ملف PDF وتحديد لغة المتن…');
  let task;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    if (!new globalThis.TextDecoder().decode(data.slice(0, 1024)).includes('%PDF-'))
      throw new Error('INVALID');
    if (ctl.signal.aborted) throw new Error('CANCEL');
    task = getDocument({
      data,
      verbosity: 0,
      isEvalSupported: false,
      useWasm: false,
      disableFontFace: true,
      useSystemFonts: true,
      stopAtErrors: true,
      enableXfa: false,
    });
    const pdf = await task.promise;
    if (pdf.numPages > 400) throw new Error('LIMIT');
    const lang = el('language').value;
    const ar = demo ? false : lang === 'auto' ? await detect(pdf) : lang === 'ar';
    const pages = await readPages(
      pdf,
      ar,
      doc.createElement('canvas'),
      (i, n) => {
        text('step', 'فحص الصفحة ' + i + ' من ' + n);
        el('meter').value = i / n;
      },
      ctl.signal,
    );
    const name = demo ? 'مثال اصطناعي' : el('student').value.trim() || file.name;
    show(
      decide(pages, ar),
      name.replace(/[\u202a-\u202e\u2066-\u2069]/g, ''),
      new Date().toISOString().slice(0, 10),
    );
    current = null;
    el('student').value = '';
  } catch (e) {
    screen('entry');
    if (!ctl.signal.aborted)
      error(
        e.name === 'PasswordException'
          ? 'الملف محمي. اختر نسخة مصرحاً بها غير محمية.'
          : e.message === 'LIMIT'
            ? 'تجاوز الملف حدود الفحص التجريبي. لم تصدر نتيجة.'
            : e.message === 'GEOMETRY'
              ? 'يحتاج الملف إلى مراجعة بشرية بسبب دوران صفحات أو مقاس غير مدعوم.'
              : 'تعذّرت قراءة الملف. تأكد من سلامته ثم أعد المحاولة. لم تصدر نتيجة.',
      );
  } finally {
    active = null;
    await task?.destroy().catch(() => {});
  }
}
el('run').onclick = () => run(current);
el('demo').onclick = () => run(example(), true);
el('cancel').onclick = () => active?.abort();
el('reset').onclick = () => {
  output = null;
  el('details').replaceChildren();
  text('info', '');
  el('language').value = 'auto';
  choose(null);
  screen('entry');
  el('drop').focus();
};
el('download').onclick = async () => {
  if (!output) return;
  error();
  el('download').disabled = true;
  el('reset').disabled = true;
  try {
    const { r, name, date } = output;
    const url = globalThis.URL.createObjectURL(await renderReport(r, name, date));
    const a = node('a', '', doc.body);
    a.href = url;
    a.download = 'PalCert-' + date + '.pdf';
    a.click();
    a.remove();
    globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(url), 30000);
  } catch {
    error('تعذّر إنشاء التقرير. أعد المحاولة في متصفح حديث.');
  } finally {
    el('download').disabled = false;
    el('reset').disabled = false;
  }
};
