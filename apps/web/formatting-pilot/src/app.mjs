import { pdfAudit } from './reference-reader.mjs';
import { getDocument, GlobalWorkerOptions } from './pdf.min.mjs';
import { propose, millimetres, verified, occurrences } from './placement.mjs';
import { readPages, decide, digest } from './analyze.mjs';
import { example } from './pdf.mjs';
import {
  indexLabel,
  reasonText,
  verdicts,
  metrics,
  ranges,
  status,
  corrections,
  guide,
  renderReport,
} from './report.mjs';
GlobalWorkerOptions.workerSrc = new globalThis.URL('./pdf.worker.min.mjs', import.meta.url).href;
const doc = globalThis.document;
// Each mounted version has its own document, worker, preview and cancellation scope.
export function mount(root, session) {
  let disposed = false;
  const el = (id) => root.getElementById(id);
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
    if (el('engineConsent')) el('engineConsent').checked = false;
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
    if (disposed) return;
    if (session) {
      r.subtitle =
        (r === corrected?.r ? 'إعادة فحص تنسيق النسخة المصححة' : 'فحص تنسيق الملف الأصلي') +
        ' • PDF • ' +
        r.total +
        ' صفحة';
      session.onResult(r === corrected?.r ? 'after' : 'before', corrected?.blob);
    }
    const box = el('details');
    box.replaceChildren();
    if (r.references) {
      const audit = r.references;
      node('h2', 'تدقيق المراجع • ' + audit.profile, box);
      node('p', audit.summary, box);
      node('p', 'تدقيق جزئي مستقل عن نتيجة التنسيق. راجع التفاصيل في التقرير.', box);
    }
    text(
      'info',
      name + '  •  ' + (r.lang === 'ar' ? 'العربية' : 'الإنجليزية') + '  •  ' + r.total + ' صفحة',
    );
    el('verdict').className = r.verdict;
    text('headline', verdicts[r.verdict]);
    text('status', status(r));
    const table = (rows, review, heading) => {
      if (!rows.length) return;
      node('h2', heading ?? (review ? 'ملاحظات للمراجعة البشرية' : 'الأخطاء وطريقة تصحيحها'), box);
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
    if (r.engine) {
      node('h2', 'نتيجة المحرك المعزول', box);
      node('p', r.engine.summary, box);
      node('p', r.engine.policy, box);
      table(r.engine.rows, false, 'مخالفات المحرك • قد تتكرر في فحص المتصفح');
    }
    showLinks(r, box);
    table(r.findings, false, r.engine ? 'مخالفات المتصفح' : undefined);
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
      task = openDocument(data);
      const pdf = await task.promise;
      if (pdf.numPages > 400) throw new Error('LIMIT');

      const ar = lang === 'auto' ? await detect(pdf) : lang === 'ar';
      const audit =
        session?.style && session.style !== 'OTHER'
          ? pdfAudit(session.style, session.profile)
          : null;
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
        audit?.collect,
      );

      if (ctl.signal.aborted) throw new Error('CANCEL');
      const r = decide(pages, ar);
      if (audit) r.references = audit.finish();
      return { pages, r };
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
      if (session && (!hash || hash !== session.hash)) throw new Error('SOURCE');
      if (ctl.signal.aborted) throw new Error('CANCEL');
      const checked = await scan(data, demo ? 'en' : el('language').value, ctl);
      if (!session && el('engineConsent')?.checked) {
        const { inspect } = await import('./engine.mjs');
        el('engineConsent').checked = false;
        text('step', 'مطابقة الملف مع محرك PalCert المعزول…');
        checked.r = await inspect(checked.r, file, hash, ctl.signal).catch(() => {
          throw new Error('ENGINE');
        });
      }
      const name = (demo ? 'مثال اصطناعي' : el('student').value.trim() || file.name).replace(
        /[\u202a-\u202e\u2066-\u2069]/g,
        '',
      );
      if (ctl.signal.aborted || disposed) return;
      original = { ...checked, file, hash, name, date: new Date().toISOString().slice(0, 10) };
      plan = propose(original.pages, original.r);
      corrected = null;
      show(original.r, name, original.date);
      current = null;
      el('student').value = '';
    } catch (e) {
      screen('entry');
      if (session && !disposed) session.onFailure();
      if (!ctl.signal.aborted)
        error(
          e.message === 'ENGINE'
            ? 'تعذّر التحقق من نتيجة المحرك المعزول. لم يصدر تقرير.'
            : e.name === 'PasswordException'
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
  el('cancel').onclick = () => {
    active?.abort();
    if (session) session.close();
  };
  el('reset').onclick = () => {
    output = null;
    original = null;
    corrected = null;
    plan = [];
    stopPreview();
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
    if (!output || disposed) return;
    error();
    el('download').disabled = true;
    el('reset').disabled = true;
    try {
      const { r, name, date } = output;
      save(
        await reportBlob(r, name, date),
        'PalCert-' + (r === corrected?.r ? 'Recheck-' : 'Report-') + date + '.pdf',
      );
    } catch {
      error('تعذّر إنشاء التقرير. أعد المحاولة في متصفح حديث.');
    } finally {
      el('download').disabled = false;
      el('reset').disabled = false;
    }
  };

  async function reportBlob(r, name, date) {
    const figures = preview?.include?.checked
      ? Array.from(preview.box.querySelectorAll('canvas'))
      : [];
    const account = session?.account && r === original?.r ? await session.account() : null;
    if (disposed) throw new Error('CANCEL');
    return renderReport(r, name, date, figures, account);
  }
  function save(blob, filename) {
    if (disposed) return;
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
    el('smart').hidden = !showPlan || (!plan.length && !r.findings.length);
    el('comparison').hidden = !corrected;
    text(
      'download',
      isCopy
        ? 'تنزيل تقرير إعادة الفحص PDF'
        : session?.account
          ? 'تنزيل تقرير المعيار والتنسيق PDF'
          : 'تنزيل التقرير PDF',
    );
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
      if (!session && original.r.engine) {
        const { inspect, consistent } = await import('./engine.mjs');
        result.r = await inspect(
          result.r,
          blob,
          await digest(await blob.arrayBuffer()),
          ctl.signal,
        );
        if (!consistent(original.r.engine, result.r.engine)) throw new Error('VERIFY');
      }
      if (ctl.signal.aborted || disposed) return;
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

  function openDocument(data) {
    return getDocument({
      data,
      verbosity: 0,
      isEvalSupported: false,
      useWasm: false,
      disableFontFace: true,
      useSystemFonts: true,
      stopAtErrors: true,
      enableXfa: false,
    });
  }
  let preview = null;
  function stopPreview() {
    const previous = preview;
    preview = null;
    if (previous) {
      previous.task?.destroy().catch(() => {});
      previous.box.replaceChildren();
      previous.btn.textContent = previous.label;
      previous.btn.setAttribute('aria-expanded', 'false');
    }
  }
  function showLinks(r, box) {
    stopPreview();
    const details = r.stats.indexDetails;
    if (!details?.length) return;
    const file = r === corrected?.r ? corrected.blob : original.file;
    const title = node('h2', 'تحديد موضع الرابط في الفهرس', box);
    title.id = 'locate';
    node(
      'p',
      'رقم صفحة PDF يُحسب من الغلاف. قارِن الرقم المكتوب في الفهرس بتذييل الوجهة، فقد يختلف عن رقم الصفحة في الملف.',
      box,
    );
    for (const d of details) {
      const card = node('section', '', box);
      card.className = 'linkCheck';
      node(
        'strong',
        'صفحة الفهرس ' + d.source + ' في ملف PDF • الرابط ' + d.linkNo + ' من الأعلى',
        card,
      );
      node('p', indexLabel(d), card);
      node('p', reasonText(d), card);
      const label = d.target ? 'عرض السطر والوجهة' : 'عرض موضع الرابط';
      const btn = node('button', label, card);
      btn.setAttribute('aria-expanded', 'false');
      const view = node('div', '', card);
      btn.onclick = async () => {
        const same = preview?.btn === btn;
        stopPreview();
        if (same) return;
        const state = { box: view, btn, label };
        preview = state;
        btn.textContent = 'إغلاق المعاينة';
        btn.setAttribute('aria-expanded', 'true');
        view.textContent = 'جارٍ فتح الصفحات محليًا…';
        try {
          const bytes = new Uint8Array(await file.arrayBuffer());
          if (preview !== state) return;
          const task = (state.task = openDocument(bytes));
          const pdf = await task.promise;
          if (preview !== state) return;
          view.replaceChildren();
          for (const isSource of d.target ? [true, false] : [true]) {
            const num = isSource ? d.source : d.target;
            const page = await pdf.getPage(num);
            if (preview !== state) return;
            const v = page.getViewport({ scale: 1 });
            const scale = Math.min(2.5, Math.sqrt(3600000 / (v.width * v.height)));
            const viewport = page.getViewport({ scale });
            const canvas = doc.createElement('canvas');
            canvas.width = Math.ceil(viewport.width);
            canvas.height = Math.ceil(viewport.height);
            const ctx = canvas.getContext('2d', { alpha: false });
            await page.render({ canvas, canvasContext: ctx, viewport, annotationMode: 0 }).promise;
            if (preview !== state) return;
            const marked =
              isSource &&
              Number.isFinite(d.top) &&
              Number.isFinite(d.bottom) &&
              d.bottom > 0 &&
              d.top < v.height;
            let out = canvas;
            if (marked) {
              const top = Math.max(0, Math.floor(d.top * scale));
              const bottom = Math.min(canvas.height, Math.ceil(d.bottom * scale));
              const from = Math.max(0, top - Math.ceil(34 * scale));
              const until = Math.min(canvas.height, bottom + Math.ceil(34 * scale));
              out = doc.createElement('canvas');
              out.width = canvas.width;
              out.height = until - from;
              const layer = out.getContext('2d');
              layer.drawImage(canvas, 0, -from);
              layer.fillStyle = 'rgba(255,192,0,.23)';
              layer.fillRect(0, top - from, out.width, Math.max(2, bottom - top));
              layer.strokeStyle = '#b66604';
              layer.lineWidth = 2;
              layer.strokeRect(1, top - from, out.width - 2, Math.max(2, bottom - top));
              canvas.width = canvas.height = 1;
            }
            const caption = isSource
              ? marked
                ? 'موضع الرابط المظلّل في الصفحة '
                : 'صفحة الفهرس '
              : 'الصفحة التي يفتحها الرابط في ملف PDF • ';
            node('p', caption + num, view);
            const pane = node('div', '', view);
            pane.className = 'pane';
            out.setAttribute('aria-label', caption + num);
            pane.append(out);
            const zoom = node('button', 'تكبير المعاينة', view);
            zoom.className = 'light';
            zoom.onclick = () => {
              zoom.textContent = pane.classList.toggle('zoomed')
                ? 'تصغير المعاينة'
                : 'تكبير المعاينة';
            };
            page.cleanup();
          }
          if (session) {
            const option = node('label', '', view);
            const include = node('input', '', option);
            include.type = 'checkbox';
            state.include = include;
            option.append(' تضمين صور هذه المعاينة في تقرير PDF. قد تظهر نصوص من الرسالة.');
          }
          node(
            'p',
            'إذا كان العنوان والرقم صحيحين فلا تغيّر الفهرس لمجرد ظهور الملاحظة. إذا كان الرابط خاطئًا أو الرقم قديمًا، حدّث الفهرس في Word وأعد تصدير PDF.',
            view,
          );
        } catch {
          if (state === preview)
            view.textContent =
              'تعذّرت المعاينة هنا. افتح صفحة الفهرس في قارئ PDF واتبع الرابط الموضّح أعلاه.';
        } finally {
          if (preview === state && state.task) {
            const task = state.task;
            state.task = null;
            await task.destroy().catch(() => {});
          }
        }
      };
    }
  }

  if (session) {
    for (const button of root.querySelectorAll('button')) button.type = 'button';
    el('entry').inert = true;
    el('language').value = session.lang;
    el('student').value = session.name;
    void run(session.file);
  }
  return {
    async report() {
      if (!output || disposed || active) throw new Error('UNAVAILABLE');
      const { r, name, date } = output;
      return reportBlob(r, name, date);
    },
    dispose() {
      disposed = true;
      active?.abort();
      stopPreview();
      output = original = corrected = current = null;
      plan = [];
      if (session) root.replaceChildren();
    },
  };
}
if (doc.body?.id === 'pilot-root') mount(doc);
