import { legacyGuide } from './iug-16.mjs';
import { ranges } from './report.mjs';

const sides = ['LEFT', 'RIGHT', 'TOP', 'BOTTOM'];
const refMap = {
  APA_DATE: 'APA.YEAR',
  APA_OTHERS: 'APA.NAMES',
  APA_PERIOD: 'APA.SOURCE',
  APA_SOURCE: 'APA.SOURCE',
  DOI_FORMAT: 'APA.DOI',
  DOI_REPEAT: 'APA.DOI',
  ORDER: 'APA.ORDER',
  UNMATCHED: 'APA.PAIR',
  UNLINKED: 'APA.PAIR',
  NO_CITATIONS: 'APA.CITE',
};
const clean = (s) =>
  String(s ?? '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
export function guideLanguage(code, version) {
  return /^REF1\.(AR|EN)\.(?:APA7|OTHER)\.PDF\.IUG\.(MASTER|PHD)\.[A-Z0-9.]+$/.test(code) &&
    ['1.6', '1.7'].includes(version)
    ? code.split('.')[1]
    : null;
}

// One projection for screen, print and export. No local observation can
// overturn a required rule or change the signed server artifact.
export function checklist(account, scan, locale = 'ar') {
  const ar = locale === 'ar',
    t = (a, b) => (ar ? a : b);
  const rows = new Map();
  const { code, version } = account;
  const language = guideLanguage(code, version);
  const legacy = version === '1.6' && code === 'REF1.EN.APA7.PDF.IUG.PHD.ENG';
  const pageNote = (ps) =>
    ps?.length ? t('ص ', 'p. ') + ranges([...new Set(ps)].sort((a, b) => a - b)) + ' • ' : '';
  const rules = [...account.rules].sort((a, b) => a.displayOrder - b.displayOrder);
  if (!rules.length || new Set(rules.map((r) => r.ruleCode)).size !== rules.length)
    throw Error('RULES');
  const add = (id, title, state, note = '', locked = false) =>
    rows.set(id, {
      id,
      title: clean(title),
      state,
      note: clean(note),
      guidance: clean(note),
      locked,
    });
  const manual = (id, title, note) => add(id, title, 'review', note);
  for (const r of rules) {
    const id = r.ruleCode;
    let title = (ar ? r.titleAr : r.titleEn) || r.titleAr || r.titleEn || id;
    if (language && id === 'COVER.DEGREE' && code.includes('.MASTER.'))
      title = t('عبارة درجة الماجستير', 'Master’s degree statement');
    let fix =
      (ar ? r.guidanceAr : r.guidanceEn) ||
      r.guidanceAr ||
      r.guidanceEn ||
      t('راجع متطلبات البند في دليل الجهة.', 'Check this item against the published requirements.');
    if (language && id === 'NUMBER.PLACE')
      fix = t(
        'وسّط رقم الصفحة في التذييل ضمن عرض المتن، وتحقق من هوامش التجليد.',
        'Center the footer number within the text block and check the binding edge.',
      );
    if (language && id === 'CITATION.TARGET.PDF')
      fix = t(
        'تحقق من أن كل رابط استشهاد يقود إلى المرجع الصحيح.',
        'Verify that each citation links to the correct reference.',
      );
    if (language && id === 'CITATION.REGION.PDF')
      fix = t(
        'تحقق من وجود قائمة المراجع. صدّر ملف PDF موسومًا لتسهيل قراءتها.',
        'Check that the reference list is present. Export a tagged PDF to help identify it.',
      );
    const issue = account.findings?.find((x) => x.code === id);
    const state =
      r.outcome === 'FAIL'
        ? 'fail'
        : r.requiresReview || r.indeterminateFactCount > 0
          ? 'review'
          : r.outcome === 'PASS'
            ? 'pass'
            : r.outcome === 'NOT_APPLICABLE'
              ? 'na'
              : 'review';
    const sample = r.violationsTruncated
      ? t('عينة من ', 'Sample of ') + r.totalViolationCount + ' • '
      : '';
    add(
      id,
      title,
      state,
      state === 'na'
        ? t('لا ينطبق', 'Not applicable')
        : state === 'pass'
          ? ''
          : sample + pageNote(issue?.pages) + fix,
      !!r.blocking ||
        r.severity !== 'INFO' ||
        (r.evaluationMode !== 'MANUAL' && !id.startsWith('PDF.INSET.')) ||
        (r.evaluationMode === 'MANUAL' && state !== 'review'),
    );
  }
  if (legacy)
    for (const [id, ta, te, fa, fe] of legacyGuide)
      if (!rows.has(id)) manual(id, t(ta, te), t(fa, fe));
  const layout = scan?.layout;
  const stats = layout?.stats || {};
  const issues = [...(layout?.findings || []), ...(layout?.review || [])];
  function set(id, state, ps = [], note = '') {
    const r = rows.get(id);
    if (!r || r.locked) return;
    r.state = state;
    r.note = pageNote(ps) + [note, state === 'pass' ? '' : r.guidance].filter(Boolean).join(' ');
  }
  if (language) {
    const arabic = language === 'AR';
    const find = (k) => issues.find((x) => x.code === k);
    const matches = layout && layout.lang === language.toLowerCase();
    // Replace only advisory whole-page ink probes. The binding edge mirrors
    // with language. Covers, separator sheets, footers and appendices are not body.
    const margins = rows.get('PAGE.MARGINS');
    if (margins && !margins.locked) rows.delete('PAGE.MARGINS');
    sides.forEach((side, i) => {
      const id = 'PDF.INSET.' + side;
      if (rows.get(id)?.locked) return;
      const mm = (arabic ? 1 : 0) === i ? 35 : 30;
      const name = t(['الأيسر', 'الأيمن', 'العلوي', 'السفلي'][i], side.toLowerCase());
      const title =
        t('هامش المتن ' + name, 'Body margin · ' + name) + ' (' + mm + t(' مم)', ' mm)');
      const fix = t(
        'اضبط الهامش ' + name + ' على ' + mm + ' مم وراجع العناصر الممتدة خارجه.',
        'Set the ' + name + ' margin to ' + mm + ' mm and check overflowing objects.',
      );
      manual(id, title, fix);
      if (!matches) return;
      const bad = find('inset' + i);
      const scope =
        t('صفحات المتن المقاسة ', 'Measured body pages ') +
        (stats.measured || 0) +
        ' / ' +
        (stats.eligible || 0) +
        '.';
      if (bad) set(id, 'fail', bad.pages, scope);
      else if (stats.measured > 0 && stats.measured === stats.eligible && !find('borderline'))
        set(id, 'pass', [], scope);
      else set(id, 'review', find('borderline')?.pages, scope);
    });
    if (matches) {
      if (stats.thirdPage === 'blank') set('FRONT.RESERVED', 'pass', [3]);
      if (['missing', 'marked'].includes(stats.thirdPage))
        set(
          'FRONT.RESERVED',
          'fail',
          [3],
          stats.thirdPage === 'missing' ? t('الصفحة مفقودة.', 'Missing page.') : '',
        );
      const map = {
        cover: arabic ? 'COVER.TITLE.AR' : 'COVER.TITLE.EN',
        digits: 'NUMBER.BODY',
        sequence: 'NUMBER.BODY',
        intro: 'NUMBER.BODY',
        introReview: 'NUMBER.BODY',
        letters: 'NUMBER.FRONT',
        separator: 'HEAD.CHAPTER',
        footer: 'NUMBER.PLACE',
        nearFooter: 'NUMBER.PLACE',
        table: 'TABLE.SIZE',
        chapter: 'TABLE.CAPTION',
        body13: 'BODY.SIZE',
        abstractAr: 'ABSTRACT.AR.MIN',
        abstractEn: 'ABSTRACT.LENGTH',
        mismatch: 'LISTS.MATCH',
        links: 'TOC.MATCH',
        unread: 'TOC.MATCH',
        missingIndex: 'TOC.MATCH',
      };
      if (stats.frontComplete) set('NUMBER.FRONT', 'pass');
      if (stats.numbered) set('NUMBER.BODY', 'pass');
      if (stats.centered) set('NUMBER.PLACE', 'pass');
      if (stats.links && stats.matched === stats.links && !stats.unverified)
        set(
          'TOC.MATCH',
          'pass',
          [],
          t('تطابقت أرقام المداخل المقروءة فقط. ', 'Readable linked page labels only. ') +
            stats.matched,
        );
      const abs = scan.abstracts || [];
      if (abs.length === 2 && abs[0].language !== abs[1].language)
        set(
          'ABSTRACT.ORDER',
          abs[0].language === language ? 'pass' : 'fail',
          abs.map((x) => x.page),
        );
      if (abs.length === 2 && abs[0].language !== abs[1].language && abs.every((x) => x.contained))
        set(
          'ABSTRACT.LENGTH',
          'pass',
          abs.map((x) => x.page),
        );
      const translation = abs.find((x) => x.language === 'AR');
      if (!arabic && translation?.words > 0) {
        const evidence =
          t('عدد الكلمات العربية المقروءة ', 'Readable Arabic word count ') +
          translation.words +
          '.';
        set(
          'ABSTRACT.AR.MIN',
          translation.words >= 200 && translation.contained ? 'pass' : 'review',
          [translation.page],
          evidence,
        );
      }
      for (const x of issues) {
        const id = map[x.code];
        if (!id || rows.get(id)?.state === 'fail') continue;
        if (x.code === 'abstractAr' && translation?.words) continue;
        set(id, layout.findings.includes(x) ? 'fail' : 'review', x.pages, ar ? x.title + '.' : '');
      }
      if (stats.tableSizes?.length) set('TABLE.CAPTION', 'fail', stats.tableSizes);
      if (stats.figureSizes?.length) set('FIG.CAPTION', 'fail', stats.figureSizes);
      if (scan.sizeWarnings?.length && rows.get('BODY.SIZE')?.state !== 'fail')
        set(
          'BODY.SIZE',
          'review',
          scan.sizeWarnings,
          t('قياسات متفاوتة في سطور طويلة.', 'Long lines vary in size.'),
        );
      for (const key of ['language', 'body', 'scan', 'image', 'appendix', 'prelimMargins']) {
        const x = find(key);
        if (!x) continue;
        const english = {
          language: [
            'Language and text coverage',
            'Check the selected language and export a PDF with extractable text.',
          ],
          body: [
            'Body coverage',
            'Verify the start of the introduction and the printed page numbers.',
          ],
          scan: [
            'Image-only or sparse pages',
            'Inspect these pages and export readable text where appropriate.',
          ],
          image: ['Visual review', 'Check the content on these pages visually.'],
          appendix: ['Appendix margins', 'Inspect the binding edge and appendix exceptions.'],
          prelimMargins: [
            'Preliminary margins',
            'Check the binding and outside margins on preliminary pages.',
          ],
        }[key];
        manual(
          'LAYOUT.' + key,
          ar ? x.title : english[0],
          pageNote(x.pages) + (ar ? x.fix : english[1]),
        );
      }
    } else
      manual(
        'LAYOUT.UNAVAILABLE',
        t('قياسات التنسيق', 'Layout measurements'),
        t(
          'تعذرت قراءة النسخة. لا يُعتمد على قياس جميع الصفحات بدل المتن.',
          'Source unavailable. Body coverage is unknown.',
        ),
      );
  }
  const a = scan?.references;
  if (a) {
    const list = [...(a.findings || []), ...(a.review || [])];
    const groups = new Map();
    for (const x of list) {
      const id = rows.has(refMap[x.code]) ? refMap[x.code] : 'AUDIT.' + x.code;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(x);
    }
    for (const [id, items] of groups) {
      const x = items[0];
      const note =
        [...new Set(items.map((v) => v.location))].filter(Boolean).join('، ') +
        ' ' +
        x.title +
        ' • ' +
        x.fix;
      if (!rows.has(id)) manual(id, x.title, note);
      else if (rows.get(id).state === 'review') rows.get(id).note += ' ' + note;
    }
    const coverage = ar
      ? a.summary
      : a.unavailable
        ? 'References could not be read. Inspect the list manually.'
        : 'References read ' + a.entries + ' • tentative links ' + a.linked + '.';
    const pair = rows.get('APA.PAIR');
    if (pair?.state === 'review') pair.note += ' ' + coverage;
    else if (a.unavailable || !list.length)
      manual('AUDIT.SCOPE', t('نطاق تدقيق المراجع', 'Reference coverage'), coverage);
  }
  const preferred = ['PAGE.WIDTH', 'PAGE.HEIGHT', ...sides.map((x) => 'PDF.INSET.' + x)];
  const order = (id) => {
    const pos = preferred.indexOf(id);
    return pos < 0 ? (id.startsWith('CITATION.') ? 100 : 50) : pos;
  };
  const values = [...rows.values()];
  if (language) values.sort((a, b) => order(a.id) - order(b.id));
  const items = values.map(({ id, state, title, note }, i) => ({
    id,
    serial: i + 1,
    state,
    title,
    note: state === 'review' ? t('للمراجعة • ', 'Review • ') + note : note.replace(/ • $/, ''),
  }));
  const totals = Object.fromEntries(
    ['pass', 'fail', 'review', 'na'].map((s) => [s, items.filter((x) => x.state === s).length]),
  );
  return {
    ar,
    items,
    totals,
    name: account.name,
    standard: account.standard,
    date: account.date,
    id: account.id,
    source: language
      ? t(
          'مواصفات كتابة الرسائل الجامعية باللغة ' + (language === 'AR' ? 'العربية' : 'الإنجليزية'),
          'IUG thesis guide · ' + (language === 'AR' ? 'Arabic' : 'English'),
        )
      : account.footer,
    title: t('تقرير الفحص الشامل', 'Comprehensive check report'),
    columns: ar
      ? ['مسلسل', 'البند', 'مطابق', 'غير مطابق', 'ملاحظة']
      : ['No.', 'Item', 'Pass', 'Fail', 'Note'],
    summary:
      t('مطابق ', 'Passed ') +
      totals.pass +
      t('   •   غير مطابق ', '   •   Failed ') +
      totals.fail +
      t('   •   للمراجعة ', '   •   Review ') +
      totals.review +
      t('   •   لا ينطبق ', '   •   N/A ') +
      totals.na,
    scope: t(
      'الخانتان الفارغتان تعنيان أن البند يحتاج مراجعة أو لا ينطبق. هذا التقرير لا يمنح اعتمادًا.',
      'Empty boxes mean review or not applicable. This report does not certify acceptance.',
    ),
  };
}
