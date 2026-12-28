import { standardProfile, versionKey, referenceCode } from './standard-profile.mjs';

import { ranges } from './report.mjs';

const sides = ['LEFT', 'RIGHT', 'TOP', 'BOTTOM'];
const refMap = {
  AUTHOR: 'APA.NAMES',
  AUTHORS: 'APA.NAMES',
  DATE: 'APA.YEAR',
  DOI: 'APA.DOI',
  TITLE: 'APA.SOURCE',
  ELEMENTS: 'APA.SOURCE',
  APA_DATE: 'APA.YEAR',
  APA_OTHERS: 'APA.NAMES',
  APA_PERIOD: 'APA.SOURCE',
  APA_SOURCE: 'APA.SOURCE',
  DOI_FORMAT: 'APA.DOI',
  DOI_REPEAT: 'APA.DOI',
  ORDER: 'APA.ORDER',
};
const clean = (s) =>
  String(s ?? '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
// One projection for screen, print and export. No local observation can
// overturn a required rule or change the signed server artifact.
export function checklist(account, scan, locale = 'ar') {
  const ar = locale === 'ar',
    t = (a, b) => (ar ? a : b);
  const rows = new Map();
  const code = referenceCode(account);
  const profile = standardProfile(account);
  const language = profile?.language;
  const settings = profile?.settings;
  const binding = versionKey(account);
  // Reject stale evidence, including an otherwise identical code in another tenant.
  if (!binding || scan?.binding !== binding) scan = undefined;
  const guided = !!language && !profile.legacy;
  const final = guided && account.mathStage === 'final';
  const stage = final ? scan?.guide?.final : scan?.guide?.pre;
  const external = [];
  const legacy = profile?.legacy;
  const configs = profile?.rules ?? {};
  const interpolate = (text) =>
    text.replace(/\{([A-Za-z]+)\}/g, (token, key) =>
      Object.hasOwn(settings, key) && ['number', 'string'].includes(typeof settings[key])
        ? String(settings[key])
        : token,
    );
  const titleFor = (c) => interpolate(t(c.titleAr, c.titleEn)),
    fixFor = (c) => interpolate(t(c.fixAr, c.fixEn));
  const extraRule = (id) =>
    id.startsWith('APA.')
      ? profile.style === 'APA7'
      : id.startsWith('CHI.')
        ? profile.style === 'CHICAGO18NB'
        : id.startsWith('HUM.')
          ? profile.style === 'OTHER'
          : true;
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
    const absentTagProbe =
      language &&
      !r.blocking &&
      r.severity === 'INFO' &&
      r.outcome === 'INDETERMINATE' &&
      ['CITATION.REGION.PDF', 'CITATION.TARGET.PDF'].includes(id) &&
      !r.requiresReview &&
      (scan?.semanticTags?.[id === 'CITATION.REGION.PDF' ? 'entry' : 'citation'] === false ||
        (!scan?.semanticTags && scan?.tagged === false));
    const state = absentTagProbe
      ? 'na'
      : r.outcome === 'FAIL'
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
        ? absentTagProbe
          ? t(
              'لا توجد وسوم PDF من النوع المطلوب لهذا البند الإرشادي. يُفحص نص المراجع بشكل مستقل.',
              'No matching PDF tags for this advisory check. Reference text is checked separately.',
            )
          : t('لا ينطبق', 'Not applicable')
        : state === 'pass'
          ? ''
          : sample + pageNote(issue?.pages) + fix,
      !!r.blocking ||
        r.severity !== 'INFO' ||
        (r.evaluationMode !== 'MANUAL' && !id.startsWith('PDF.INSET.')) ||
        (r.evaluationMode === 'MANUAL' && state !== 'review'),
    );
  }
  for (const [id, c] of Object.entries(configs)) {
    if (!c.enabled || !extraRule(id)) {
      if (!rows.get(id)?.locked) rows.delete(id);
      continue;
    }
    if (
      !rows.has(id) &&
      c.standalone &&
      extraRule(id) &&
      !/^(AUDIT|LAYOUT)\./.test(id) &&
      (profile.kind === 'math') === id.startsWith('MATH.') &&
      !/^(?:APA\.(?:BOOK|THESIS|JOURNAL|STYLE)\.|NUMBER\.(?:START|WESTERN)$|LISTS\.TABLE\.PAGE$)/.test(
        id,
      )
    )
      manual(id, titleFor(c), fixFor(c));
  }
  const layout = scan?.layout;
  const stats = layout?.stats || {};
  const issues = [...(layout?.findings || []), ...(layout?.review || [])];
  function set(id, state, ps = [], note = '') {
    const r = rows.get(id);
    if (!r || r.locked) return;
    r.state = state;
    r.note = pageNote(ps) + [note, state === 'pass' ? '' : r.guidance].filter(Boolean).join(' ');
  }
  const hasLayout =
    legacy ||
    [...rows.keys()].some((ruleCode) =>
      /^(?:PDF\.INSET\.|PAGE\.MARGINS$|(?:COVER|FRONT|ABSTRACT|BODY|HEAD|NUMBER|TABLE|EQUATION|FIG|TOC|LISTS|ORDER)\.)/.test(
        ruleCode,
      ),
    );
  if (language && hasLayout) {
    const arabic = language === 'AR';
    const find = (k) => issues.find((x) => x.code === k);
    const matches = layout && layout.lang === language.toLowerCase();
    // Replace only advisory whole-page ink probes. The binding edge mirrors
    // with language. Covers, separator sheets, footers and appendices are not body.
    const margins = rows.get('PAGE.MARGINS');
    const expandMargins = margins && !margins.locked && margins.state !== 'na';
    if (expandMargins) rows.delete('PAGE.MARGINS');
    sides.forEach((side, i) => {
      const id = 'PDF.INSET.' + side;
      // A combined guide margin can be detailed by side. A guide without
      // that requirement must not acquire unrelated margin checks.
      if (!legacy && !expandMargins && !rows.has(id)) return;
      if (rows.get(id)?.state === 'na') return;
      if (rows.get(id)?.locked) return;
      const mm = settings.margins[i];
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
      if (!final) {
        if (stats.thirdPage === 'blank') set('FRONT.RESERVED', 'pass', [settings.reservedPage]);
        if (['missing', 'marked'].includes(stats.thirdPage))
          set(
            'FRONT.RESERVED',
            'fail',
            [settings.reservedPage],
            stats.thirdPage === 'missing' ? t('الصفحة مفقودة.', 'Missing page.') : '',
          );
      } else if (!rows.get('FRONT.RESERVED')?.locked) rows.delete('FRONT.RESERVED');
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
          translation.words >= settings.arabicAbstractMinimum && translation.contained
            ? 'pass'
            : 'review',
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
        if (
          (key === 'prelimMargins' || key === 'appendix') &&
          !margins &&
          !sides.some((side) => rows.has('PDF.INSET.' + side))
        )
          continue;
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
          image: ['Sparse text', 'Export a searchable PDF and include figure captions.'],
          appendix: ['Appendix margins', 'Inspect the binding edge and appendix exceptions.'],
          prelimMargins: [
            'Preliminary margins',
            'Check the binding and outside margins on preliminary pages.',
          ],
        }[key];
        manual(
          'LAYOUT.' + key,
          ar ? (key === 'scan' ? 'صفحات بلا نص مقروء' : x.title) : english[0],
          pageNote(x.pages) +
            (ar
              ? ['image', 'scan'].includes(key)
                ? 'صدّر ملف PDF بنص قابل للبحث وأظهر عناوين الأشكال.'
                : x.fix
              : english[1]),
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

  // Only omit advisory guide entries whose evidence lives outside PDF.
  // A blocking, failed or institution-controlled result is never filtered.
  const math = profile?.kind === 'math';
  const draft = math && account.mathStage === 'pre-defence';
  const iug = language || math;
  if (iug) {
    const outside = [
      // Published snapshots can still carry the retired examiner-only advisory rows.
      'APA.CITE',
      'APA.PAIR',
      'ABSTRACT.TRANSLATION',
      'BODY.LEADING',
      'BODY.PARAGRAPH',
      'BODY.PROOF',
      'LISTS.SOURCE',
      'PRINT.PAPER',
      'PRINT.MEDIA',
      'CHI.SYSTEM',
    ];
    for (const id of outside) {
      const r = rows.get(id);
      if (r && !r.locked && r.state === 'review') {
        if (
          guided &&
          (id === 'BODY.LEADING' || id === 'BODY.PARAGRAPH' || scan?.guide?.common?.[id])
        )
          continue;
        if (guided) external.push(r.guidance);
        rows.delete(id);
      }
    }
    if (guided) {
      if (rows.has('COVER.FIELDS'))
        external.push(
          t(
            'طابق أسماء الباحث والمشرفين والبرنامج والعنوان مع سجل الجامعة.',
            'Match the researcher, supervisors, programme and title to university records.',
          ),
        );
      if (rows.has('BODY.PARAGRAPH'))
        external.push(
          t(
            `راجع إعدادات المصدر للتأكد من ${settings.paragraphGap} نقاط قبل الفقرة وبعدها. قياس PDF تقدير للفاصل الظاهر فقط.`,
            `Verify ${settings.paragraphGap} pt before and after in the source. PDF measurements estimate the visible gap only.`,
          ),
        );
      if (rows.has('TOC.MATCH'))
        external.push(
          t(
            'طابق نصوص العناوين والفهارس مع الأصل، وراجع حدود الهوامش في إعدادات الصفحة.',
            'Check heading text, index entries and page margins against the source.',
          ),
        );
      if (rows.has('BODY.VERSE') && scan?.digital?.['BODY.VERSE']?.state !== 'na')
        external.push(
          t(
            'راجع ضبط الآيات والرسم العثماني ومصدر الاقتباس.',
            'Verify verse marks, Uthmanic script and attribution.',
          ),
        );
      if (rows.has('FRONT.ACK') && scan?.digital?.['FRONT.ACK']?.state !== 'na')
        external.push(
          t(
            'راجع اختصاص الشكر بالمشرفين والمساهمين فقط.',
            'Check that acknowledgements cover supervisors and contributors only.',
          ),
        );
      if (rows.has('APA.NAMES') || rows.has('CHI.NOTES') || rows.has('HUM.NOTE'))
        external.push(
          t(
            'راجع الإحالات المركبة والاستثناءات والمصادر غير المقروءة وفق دليل التخصص.',
            'Verify complex citations, exceptions and unreadable sources against the selected style guide.',
          ),
        );
    }
    if (math)
      external.push(
        t(
          'راجع قالب الرياضيات المعتمد للغلاف والصفحات التمهيدية. لا يشمل هذا المسار المتن أو أسلوب التوثيق.',
          'Verify the cover and preliminary pages against the mathematics template. Body and citation style are outside this profile.',
        ),
      );
    for (const [id, r] of rows) {
      if (r.locked || r.state === 'fail') continue;
      const config = configs[id];
      if (
        config?.enabled &&
        !/^(AUDIT|LAYOUT)\./.test(id) &&
        !id.startsWith('PDF.INSET.') &&
        r.state === 'review'
      ) {
        r.title = titleFor(config);
        if (r.note === r.guidance) r.note = fixFor(config);
        r.guidance = fixFor(config);
      }
      if (language && layout?.lang !== language.toLowerCase()) continue;
      const original = scan?.digital?.[id];
      const extra = guided ? (stage?.[id] ?? scan?.guide?.common?.[id]) : undefined;
      const obs = original?.state === 'fail' ? original : (extra ?? original);
      if (!obs || !['pass', 'fail', 'review', 'na'].includes(obs.state)) continue;
      // Only the absent approval sheet can be deferred, and only before defence.
      if (
        draft &&
        id === 'MATH.DECISION' &&
        obs.absent &&
        obs.state === 'fail' &&
        r.state === 'review'
      ) {
        r.state = 'na';
        r.note = t(
          'صفحة الحكم مؤجلة إلى التسليم النهائي.',
          'Approval is deferred until final submission.',
        );
        continue;
      }
      if (math && obs.state === 'na') continue;
      if (obs.state === 'na') {
        if (r.state === 'review') {
          r.state = 'na';
          r.note = t('لا ينطبق على العناصر المقروءة.', 'Not applicable to the readable elements.');
        }
        continue;
      }
      const evidence = obs.value
        ? t('مواضع محتملة ', 'Potential locations ') + obs.value + '.'
        : '';
      set(id, obs.state, obs.pages, evidence);
    }
  }

  // Diagnostics belong to the selected reference profile only. In
  // particular, a different draft must not add its notes to mathematics.
  const a = referenceCode(account) ? scan?.references : undefined;
  const referenceStyle = /^REF1\.(?:AR|EN)\.([^.]+)\./.exec(code)?.[1];
  if (a && !math && referenceStyle && referenceStyle !== 'OTHER' && a.style === referenceStyle) {
    const list = [...(a.findings || []), ...(a.review || [])];
    // A previously loaded reader can still supply obsolete citation diagnostics.
    const bibliographyOnly = a.style?.startsWith('APA') || code.includes('.APA7.');
    const groups = new Map();
    for (const x of list) {
      if (
        bibliographyOnly &&
        ['YEAR', 'AMBIGUOUS', 'UNMATCHED', 'UNLINKED', 'NO_CITATIONS', 'SEPARATOR'].includes(x.code)
      )
        continue;
      // Preserve a note-link warning on the existing Chicago row, once.
      if (
        a.style === 'CHICAGO18NB' &&
        x.code === 'NOTES' &&
        rows.get('CHI.NOTES')?.state === 'review'
      ) {
        rows.get('CHI.NOTES').note += t(
          ' راجع أرقام الحواشي وبياناتها لعدم كفاية أدلة الربط.',
          ' Check the note numbers and details. Their links could not be confirmed.',
        );
        continue;
      }
      if (configs[refMap[x.code]]?.enabled === false) continue;
      const id = rows.has(refMap[x.code]) ? refMap[x.code] : 'AUDIT.' + x.code;
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(x);
    }
    for (const [id, items] of groups) {
      const x = items[0];
      const note =
        [...new Set(items.map((v) => v.location))].filter(Boolean).slice(0, 6).join('، ') +
        (items.length > 6 ? t(' ومواضع أخرى', ' and more') : '') +
        ' ' +
        x.title +
        ' • ' +
        x.fix;
      if (!rows.has(id)) manual(id, x.title, note);
      else if (['review', 'fail'].includes(rows.get(id).state)) rows.get(id).note += ' ' + note;
    }
    if (a.unavailable)
      manual(
        'AUDIT.SCOPE',
        t('نطاق تدقيق المراجع', 'Reference coverage'),
        ar ? a.summary : 'Export readable text under a References heading.',
      );
  }
  if (guided && scan?.edition && layout?.lang === language.toLowerCase()) {
    for (const [id, c] of Object.entries(configs)) {
      if (!c.enabled || !extraRule(id)) continue;
      const title = titleFor(c),
        fix = fixFor(c);
      const observed = scan.edition[id];
      if (!observed || !['pass', 'fail', 'review'].includes(observed.state)) continue;
      const previous = rows.get(id);
      if (previous?.locked) continue;
      const count = observed.count
        ? t('عدد المراجع المحددة ', 'Identified entries ') + observed.count + ' • '
        : '';
      const evidence =
        id === 'NUMBER.WESTERN' && observed.state === 'pass'
          ? t('النص القابل للاستخراج فقط.', 'Extractable text only.')
          : '';
      add(
        id,
        title,
        observed.state,
        (pageNote(observed.pages) + count + (observed.state === 'pass' ? evidence : fix)).replace(
          / • $/u,
          '',
        ),
      );
    }
  }
  const preferred = ['PAGE.WIDTH', 'PAGE.HEIGHT', ...sides.map((x) => 'PDF.INSET.' + x)];
  const order = (id) => {
    const pos = preferred.indexOf(id);
    return pos < 0 ? (id.startsWith('CITATION.') ? 100 : 50) : pos;
  };
  // Project only after all evidence and stage decisions have been applied.
  // The same sequential rows feed the screen, print, saved copy and PDF.
  for (const [id, r] of rows) {
    const c = configs[id];
    if (r.locked) continue;
    if (
      c?.enabled === false ||
      (profile?.custom && !c && !account.rules.some((rule) => rule.ruleCode === id))
    ) {
      rows.delete(id);
      continue;
    }
    if (c?.customText) {
      r.title = titleFor(c);
      if (r.state !== 'pass')
        r.note = (r.note.match(/^(?:ص |p\. )[^•]+• /u)?.[0] ?? '') + fixFor(c);
    }
  }
  const values = [...rows.values()].filter((row) => row.state !== 'na');
  if (language) values.sort((a, b) => order(a.id) - order(b.id));
  if (guided && scan?.edition) {
    // Keep related rows beside the original checks in both report languages.
    for (const [id, after] of [
      ['NUMBER.START', 'NUMBER.FRONT'],
      ['NUMBER.WESTERN', 'NUMBER.BODY'],
      ['LISTS.TABLE.PAGE', 'LISTS.MATCH'],
    ]) {
      const i = values.findIndex((row) => row.id === id);
      const anchor = values.find((row) => row.id === after);
      if (i >= 0 && anchor) {
        const [row] = values.splice(i, 1);
        values.splice(values.indexOf(anchor) + 1, 0, row);
      }
    }
  }
  const items = values.map(({ id, state, title, note }, i) => ({
    id,
    serial: i + 1,
    state,
    title,
    note:
      state === 'review'
        ? t('تعذّر القياس • ', 'Unverified • ') +
          (note || t('صدّر PDF بنص قابل للبحث وأعد الفحص.', 'Export searchable text and retry.'))
        : note.replace(/ • $/, ''),
  }));
  const totals = Object.fromEntries(
    ['pass', 'fail', 'review'].map((s) => [s, items.filter((x) => x.state === s).length]),
  );
  // Browser result is a formatting decision. The archived server report
  // remains the sole authority for official submission and verification.
  const unresolved = items.filter((x) => x.state === 'review');
  const passed =
    (account.verdict === undefined || account.verdict === 'pass') &&
    totals.pass > 0 &&
    !totals.fail &&
    !unresolved.length;
  const verdict = passed
    ? t('اجتاز الفحص', 'Passed the check')
    : t('لم يجتز الفحص', 'Did not pass the check');
  return {
    ar,
    passed,
    verdict,
    items,
    totals,
    name: account.name,
    standard: account.standard,
    date: account.date,
    id: account.id,
    external,
    reviewAdvice: Object.fromEntries(
      Object.entries(configs)
        .filter(([, c]) => c.enabled && (c.reviewAr || c.reviewEn))
        .map(([id, c]) => [id, interpolate(t(c.reviewAr, c.reviewEn))]),
    ),
    profileKind: profile?.custom ? undefined : profile?.kind,
    source: profile?.custom
      ? account.footer
      : math
        ? draft
          ? t(
              'الرياضيات • قبل المناقشة • الإقرار مطلوب والحكم مؤجل',
              'Mathematics · Pre-defence · Declaration required, approval deferred',
            )
          : t(
              'الرياضيات • التسليم النهائي • الإقرار والحكم مطلوبان',
              'Mathematics · Final submission · Declaration and approval required',
            )
        : language
          ? t(
              'مواصفات كتابة الرسائل الجامعية باللغة ' +
                (language === 'AR' ? 'العربية' : 'الإنجليزية') +
                (guided ? (final ? ' • التسليم النهائي' : ' • قبل المناقشة') : ''),
              'Thesis guide · ' +
                (language === 'AR' ? 'Arabic' : 'English') +
                (guided ? (final ? ' · Final submission' : ' · Pre-defence') : ''),
            )
          : account.footer,
    title: t('تقرير الفحص الشامل', 'Comprehensive check report'),
    columns: ar
      ? ['مسلسل', 'البند', 'مطابق', 'غير مطابق', 'ملاحظة']
      : ['No.', 'Item', 'Pass', 'Fail', 'Note'],
    summary: !items.length
      ? t('لا توجد بنود قابلة للتقييم في هذا المستند.', 'No assessable items for this document.')
      : t('مطابق ', 'Passed ') +
        totals.pass +
        t('   •   غير مطابق ', '   •   Failed ') +
        totals.fail +
        t('   •   تعذّر القياس ', '   •   Unverified ') +
        totals.review,
    scope: t(
      'النتيجة تخص فحص تنسيق PDF فقط. تعذّر القياس يمنع الاجتياز ولا يثبت وجود مخالفة.',
      'PDF formatting only. Missing evidence prevents a pass but does not prove a violation.',
    ),
  };
}
