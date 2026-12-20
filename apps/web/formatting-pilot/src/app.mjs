import { getDocument, GlobalWorkerOptions } from './pdf.min.mjs';
import { propose, millimetres, verified, occurrences } from './placement.mjs';
import { readPages, decide, digest } from './analyze.mjs';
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
let original = null,
  corrected = null,
  plan = [];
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
  presentFix(r);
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
async function scan(data, lang, ctl, moves = []) {
  let task;
  try {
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

    const ar = lang === 'auto' ? await detect(pdf) : lang === 'ar';
    const pages = await readPages(
      pdf,
      ar,
      doc.createElement('canvas'),
      (i, n) => {
        text('step', 'فحص الصفحة ' + i + ' من ' + n);
        el('meter').value = i / n;
      },
      ctl.signal,
      true,
      moves,
    );

    if (ctl.signal.aborted) throw new Error('CANCEL');
    return { pages, r: decide(pages, ar) };
  } finally {
    await task?.destroy().catch(() => {});
  }
}
async function run(file, demo = false) {
  if (!file || active) return;
  const ctl = new globalThis.AbortController();
  active = ctl;
  error();
  screen('busy');
  el('meter').value = 0;
  text('step', 'فتح ملف PDF وتحديد لغة المتن…');

  try {
    const data = new Uint8Array(await file.arrayBuffer());
    if (!new globalThis.TextDecoder().decode(data.slice(0, 1024)).includes('%PDF-'))
      throw new Error('INVALID');
    if (ctl.signal.aborted) throw new Error('CANCEL');
    const hash = globalThis.crypto?.subtle ? await digest(data) : null;
    const checked = await scan(data, demo ? 'en' : el('language').value, ctl);
    const name = (demo ? 'مثال اصطناعي' : el('student').value.trim() || file.name).replace(
      /[\u202a-\u202e\u2066-\u2069]/g,
      '',
    );
    original = { ...checked, file, hash, name, date: new Date().toISOString().slice(0, 10) };
    plan = propose(original.pages, original.r);
    corrected = null;
    show(original.r, name, original.date);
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
  }
}
el('run').onclick = () => run(current);
el('demo').onclick = () => run(example(), true);
el('cancel').onclick = () => active?.abort();
el('reset').onclick = () => {
  output = null;
  original = null;
  corrected = null;
  plan = [];
  el('moveList').replaceChildren();
  el('delta').replaceChildren();
  error();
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
    save(
      await renderReport(r, name, date),
      'PalCert-' + (r === corrected?.r ? 'Recheck-' : 'Report-') + date + '.pdf',
    );
  } catch {
    error('تعذّر إنشاء التقرير. أعد المحاولة في متصفح حديث.');
  } finally {
    el('download').disabled = false;
    el('reset').disabled = false;
  }
};

function save(blob, filename) {
  const url = globalThis.URL.createObjectURL(blob);
  const a = node('a', '', doc.body);
  a.href = url;
  a.download = filename;
  a.click();
  a.remove();
  globalThis.setTimeout(() => globalThis.URL.revokeObjectURL(url), 30000);
}
function presentFix(r) {
  const isCopy = r === corrected?.r;
  const showPlan = !corrected && r.verdict !== 'pass';
  el('smart').hidden = !showPlan;
  el('comparison').hidden = !corrected;
  text('download', isCopy ? 'تنزيل تقرير إعادة الفحص PDF' : 'تنزيل التقرير PDF');
  if (showPlan) {
    const canFix = plan.length > 0;
    el('apply').hidden = el('moves').hidden = !canFix;
    el('moves').open = false;
    el('moveList').replaceChildren();
    text(
      'smartNote',
      canFix
        ? 'اقترح نموذج محلي ضبط موضع الكتابة والتذييل معاً في ' +
            plan.length +
            ' من أصل ' +
            r.total +
            ' صفحة. سيبقى النص وحجم الخط والملف الأصلي كما هي. قد تبقى مخالفات أخرى بعد التصحيح.'
        : 'لم نجد إزاحة آمنة تعالج الأخطاء. راجع البنود أدناه في ملف Word أو المصدر، ثم صدّر PDF جديداً وأعد فحصه.',
    );
    for (const m of plan) {
      const values = [];
      if (m.x) values.push(millimetres(m.x) + ' مم ' + (m.x > 0 ? 'يميناً' : 'يساراً'));
      if (m.y) values.push(millimetres(m.y) + ' مم ' + (m.y > 0 ? 'إلى الأسفل' : 'إلى الأعلى'));
      node('p', 'صفحة ' + m.page + '  •  ' + values.join('، '), el('moveList'));
    }
  }
  if (!corrected) return;
  const box = el('delta');
  box.replaceChildren();
  const table = node('table', '', box);
  const header = table.createTHead().insertRow();
  for (const col of ['البند', 'الأصل', 'النسخة المصححة']) node('th', col, header);
  const body = table.createTBody();
  const summary = { pass: 'اجتاز', fail: 'لم يجتز', review: 'مراجعة بشرية' };
  for (const [title, get] of [
    ['الحكم', (r) => summary[r.verdict]],
    ['مواضع الأخطاء', (r) => occurrences(r.findings)],
    ['صفحات تجاوز الهوامش', (r) => r.stats.marginPages],
    ['بنود المراجعة', (r) => r.review.length],
  ]) {
    const row = body.insertRow();
    for (const t of [title, get(original.r), get(corrected.r)]) node('td', t, row);
  }
  text(
    'explain',
    (isCopy ? 'تُعرض الآن نتيجة النسخة المصححة. ' : 'تُعرض الآن نتيجة الملف الأصلي. ') +
      'عدد الصفحات المعدّلة ' +
      plan.length +
      '. يُحسب كل نوع خطأ مرة لكل صفحة. ' +
      (corrected.r.verdict === 'pass'
        ? 'اجتازت النسخة الفحوص المنفّذة.'
        : 'ما زالت النسخة تحتاج إلى مراجعة البنود المتبقية قبل اعتمادها.'),
  );
  text('original', isCopy ? 'عرض الفحص الأصلي' : 'عرض إعادة الفحص');
}
function rewrite(input, signal) {
  return new Promise((resolve, reject) => {
    const worker = new globalThis.Worker(
      new globalThis.URL('./rewrite.worker.mjs', import.meta.url),
      { type: 'module' },
    );
    const stop = () => finish(null, 'CANCEL');
    const timer = globalThis.setTimeout(() => finish(null, 'LIMIT'), 45000);
    function finish(bytes, reason) {
      globalThis.clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      worker.terminate();
      if (bytes) resolve(bytes);
      else reject(new Error(reason));
    }
    worker.onmessage = (e) => finish(e.data.bytes, e.data.error);
    worker.onerror = () => finish(null, 'UNSAFE');
    signal.addEventListener('abort', stop, { once: true });
    worker.postMessage({ input, plan, total: original.r.total }, [input.buffer]);
  });
}
el('apply').onclick = async () => {
  if (active || corrected || !original || !plan.length) return;
  const ctl = new globalThis.AbortController();
  active = ctl;
  error();
  screen('busy');
  text('step', 'إعداد نسخة محلية جديدة دون الكتابة فوق الأصل…');
  el('meter').value = 0;
  try {
    const data = new Uint8Array(await original.file.arrayBuffer());
    if ((await digest(data)) !== original.hash || ctl.signal.aborted) throw new Error('SOURCE');
    const bytes = await rewrite(data, ctl.signal);
    if (ctl.signal.aborted) throw new Error('CANCEL');
    const blob = new globalThis.Blob([bytes], { type: 'application/pdf' });
    text('step', 'إعادة فحص النسخة المصححة ومقارنة صفحاتها بالأصل…');
    const result = await scan(bytes, original.r.lang, ctl, plan);
    if (!verified(original, result, plan)) throw new Error('VERIFY');
    corrected = { r: result.r, blob, name: original.name + ' • نسخة مصححة', date: original.date };
    show(corrected.r, corrected.name, corrected.date);
  } catch (e) {
    screen('result');
    if (!ctl.signal.aborted)
      error(
        e.message === 'PROTECTED'
          ? 'لا يمكن تعديل ملف موقّع أو محمي أو يحوي نماذج أو مرفقات. استخدم نسخة أصلية غير موقّعة.'
          : e.message === 'SOURCE'
            ? 'تغيّر الملف منذ الفحص. اختره مجدداً.'
            : 'لم نتمكن من إثبات سلامة التعديل وتحسّن النتيجة. لم تُتح نسخة للتنزيل. راجع التصحيح في الملف المصدر.',
      );
    el('error').scrollIntoView({ block: 'nearest' });
  } finally {
    active = null;
  }
};
el('saveCopy').onclick = () => {
  if (corrected) save(corrected.blob, 'PalCert-Corrected-' + corrected.date + '.pdf');
};
el('original').onclick = () => {
  if (!corrected) return;
  const target = output.r === corrected.r ? original : corrected;
  error();
  show(target.r, target.name, target.date);
};
