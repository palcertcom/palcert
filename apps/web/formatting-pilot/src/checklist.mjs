import { editionRules } from './edition-audit.mjs';
import { standardProfile, versionKey, referenceCode } from './standard-profile.mjs';
import { legacyGuide } from './iug-16.mjs';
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
  const { code, version } = account;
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
  const legacy = !!language && version === '1.6' && code === 'REF1.EN.APA7.PDF.IUG.PHD.ENG';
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
  const hasLayout =
    legacy ||
    rules.some(({ ruleCode }) =>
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
        if (stats.thirdPage === 'blank') set('FRONT.RESERVED', 'pass', [3]);
        if (['missing', 'marked'].includes(stats.thirdPage))
          set(
            'FRONT.RESERVED',
            'fail',
            [3],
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
            'راجع إعدادات المصدر للتأكد من 6 نقاط قبل الفقرة و6 بعدها. قياس PDF تقدير للفاصل الظاهر فقط.',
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
    const labels = {
      'MATH.DECL': ['وجود صفحة إقرار واحدة في المقدّمات', 'One declaration in the front matter'],
      'MATH.DECISION': [
        'وجود صفحة حكم واحدة عند التسليم النهائي',
        'One approval sheet at final submission',
      ],
      'MATH.ABSTRACT': [
        'وجود ملخص عربي واحد في المقدّمات',
        'One Arabic abstract in the front matter',
      ],
      'CHI.NOTES': [
        'تسلسل أرقام الحواشي ومطابقتها للإشارات المقروءة',
        'Visible note numbers and callouts',
      ],
      'CHI.FULL': [
        'المؤلف والعنوان وبيانات النشر وموضع الاقتباس في الحاشية',
        'Author, title, publication and locator in full notes',
      ],
      'CHI.SHORT': ['تمييز الإحالات المختصرة المقروءة', 'Identifiable short notes'],
      'CHI.BIB': [
        'ترتيب المراجع وتطابق الحواشي المقروءة معها',
        'Bibliography order and visible note matches',
      ],
      'CHI.ARTICLE': ['بيانات مقالات الدوريات المقروءة', 'Identifiable journal article fields'],
      'HUM.SOURCE': ['بيانات الحواشي ومواقع الاقتباس', 'Footnote fields and locators'],
      'HUM.TYPES': [
        'بيانات النشر والتاريخ في المداخل المرقمة',
        'Publication fields and date in numbered entries',
      ],
      'HUM.REPEAT': [
        'الإحالة المختصرة أول الصفحة',
        'Repeated-source notation at the start of a page',
      ],
      'HUM.ORDER': ['ترتيب عناوين المداخل المرقمة', 'Order of numbered entry titles'],
      'HUM.SCRIPTURE': [
        'وجود اسم السورة ورقم الآية بعد النص المحدد',
        'Chapter and verse locator after delimited text',
      ],
      'APA.TRANSLATED': [
        'وجود سنة في إشارات الترجمة والنقل الثانوي',
        'Year in translated and secondary citations',
      ],
      'APA.SPECIAL': [
        'مصدر الآيات وتاريخ الاتصال الشخصي',
        'Verse locators and personal communication dates',
      ],
      'REF.GAP': ['الفاصل المرئي بين المداخل المقروءة', 'Visible gap between readable entries'],

      'COVER.FIELDS': [
        'بيانات الجامعة والكلية والدراسات العليا',
        'University, faculty and graduate studies labels',
      ],
      'COVER.AUTHOR': ['تنسيق اسم الباحث', 'Researcher name formatting'],
      'COVER.TITLE.AR': ['تنسيق العنوان العربي', 'Arabic title formatting'],
      'COVER.SUPERVISOR': ['وجود بيان الإشراف', 'Supervision statement'],
      'COVER.DATE': ['تنسيق شهر المناقشة وسنتها', 'Month and year formatting'],
      'FRONT.ACK': ['موضع صفحة الشكر', 'Acknowledgements position'],
      'FRONT.DEDICATION': ['موضع صفحة الإهداء', 'Dedication position'],
      'FRONT.DECISION': ['موضع صفحة الحكم إن وُجدت', 'Decision sheet position when present'],
      'FRONT.DECLARATION': ['موضع صفحة الإقرار إن وُجدت', 'Declaration position when present'],
      'FRONT.EPIGRAPH': ['موضع صفحة الاقتباس', 'Epigraph position'],
      'BODY.INDENT': ['الإزاحة المرئية لأول سطر', 'Visible first-line indent'],
      'BODY.VERSE': ['وجود تشكيل في الآيات المحددة', 'Diacritics in delimited verses'],
      'HEAD.CHAPTER': [
        'محاذاة عنوان الفصل وحجمه ووزنه',
        'Chapter heading placement, size and weight',
      ],
      'TABLE.CAPTION': ['تنسيق عناوين الجداول وتسلسلها', 'Table caption format and sequence'],
      'FIG.CAPTION': ['تنسيق عناوين الأشكال وتسلسلها', 'Figure caption format and sequence'],
      'TOC.MATCH': ['أرقام الصفحات في روابط الفهرس', 'Linked contents page numbers'],
      'APA.NAMES': ['صيغة أسماء المؤلفين في القائمة', 'Reference author name format'],
      'APA.YEAR': ['وضوح سنوات النشر وتمييزها', 'Publication year readability and ambiguity'],
      'APA.QUOTE': ['مواضع الاقتباسات المباشرة المحددة', 'Locators for delimited quotations'],
      'APA.SOURCE': ['وجود عناصر المرجع الأساسية', 'Presence of basic reference elements'],
      'HUM.NOTE': ['تسلسل أرقام الحواشي في كل صفحة', 'Footnote numbering on each page'],
    };
    const remedies = {
      'MATH.DECL': [
        'أدرج صفحة الإقرار مرة واحدة بعنوان مقروء قبل المتن.',
        'Include one declaration with a readable heading before the body.',
      ],
      'MATH.DECISION': [
        'راجع صفحة الحكم وعنوانها قبل المتن. يلزم وجودها عند التسليم النهائي.',
        'Check the approval sheet and its heading before the body. It is required at final submission.',
      ],
      'MATH.ABSTRACT': [
        'راجع وجود صفحة واحدة بعنوان الملخص العربي المقروء.',
        'Include one Arabic abstract with an extractable heading.',
      ],
      'COVER.FIELDS': [
        'أظهر اسم الجامعة والكلية والدراسات العليا كنص مقروء في الغلاف.',
        'Include the university, faculty and graduate studies as readable cover text.',
      ],
      'COVER.SUPERVISOR': [
        'أضف عنوان الإشراف واسم المشرف كنص في الغلاف.',
        'Add a supervision label and supervisor name on the cover.',
      ],
      'COVER.AUTHOR': [
        `ضع اسم الباحث بعد سطر الإعداد بخط عريض ${settings?.author} نقطة.`,
        `Set the author below the byline in ${settings?.author} pt bold.`,
      ],
      'COVER.TITLE.AR': [
        language === 'AR'
          ? `استخدم خط Simplified Arabic عريضًا بحجم ${settings.arabicTitle} نقطة.`
          : 'استخدم خط Simplified Arabic عريضًا للعنوان العربي.',
        'Use bold Simplified Arabic for the Arabic title.',
      ],
      'COVER.DEGREE': [
        'أظهر اسم الدرجة المختارة بوضوح في الغلاف.',
        'Include the chosen degree in readable cover text.',
      ],
      'FRONT.DECLARATION': [
        'ضع الإقرار بعد الغلاف وقبل الملخصين عند تضمينه.',
        'When included, place the declaration before the abstracts.',
      ],
      'FRONT.DECISION': [
        'ضع صفحة الحكم قبل الملخصين عند تضمينها.',
        'Place the decision page before the abstracts when included.',
      ],
      'BODY.VERSE': [
        'أظهر النص المشكول بين علامتي الآية في ملف قابل للبحث.',
        'Use readable text with diacritics between verse markers.',
      ],
      'REF.GAP': [
        'اضبط المسافة بعد كل مدخل مستقل. يلزم أن يبلغ البعد بين خطّي أساس آخر سطر وأول سطر تالٍ 1.8 ضعف حجم الخط على الأقل.',
        'Adjust spacing after each entry to at least 1.8 times the font size between baselines.',
      ],
      'BODY.INDENT': [
        'اضبط إزاحة أول سطر في الفقرة على 1 سم.',
        'Set first-line indentation to 1 cm.',
      ],
      'APA.NAMES': [
        'اكتب أسماء المؤلفين في قائمة المراجع وفق APA 7 دون اختصارات المتن.',
        'Use APA 7 author names in references without in-text abbreviations.',
      ],
      'APA.QUOTE': [
        'أضف رقم الصفحة أو الفقرة إلى الاقتباس المباشر.',
        'Add a page or paragraph locator to direct quotations.',
      ],
      'HUM.NOTE': [
        'ابدأ ترقيم حواشي كل صفحة من 1 دون فجوات.',
        'Restart footnotes at 1 on each page and keep the sequence continuous.',
      ],
    };
    if (guided) {
      const titleSize = settings.arabicTitle;
      const degreeSize = settings.degree;
      Object.assign(labels, {
        'COVER.FIELDS': [
          'الجامعة والدراسات العليا والكلية والبرنامج',
          'University, graduate studies, faculty and programme',
        ],
        'COVER.SUPERVISOR': ['بيان الإشراف والاسم', 'Supervision label and name'],
        'BODY.LEADING': ['تباعد السطور المرئي (تقديري)', 'Visible line spacing (estimated)'],
        'BODY.PARAGRAPH': [
          'الفاصل المرئي بين الفقرات (تقديري)',
          'Visible paragraph gap (estimated)',
        ],
        'APA.CITE': ['أسماء وسنوات الإحالات المقروءة', 'Readable citation names and dates'],
        'APA.PAIR': ['ربط الإحالات المقروءة بالمراجع', 'Matching readable citations to references'],
        'FRONT.DEDICATION': ['موضع الإهداء وحد الصفحة', 'Dedication position and length'],
        'FRONT.ACK': ['موضع الشكر وحد الصفحة', 'Acknowledgements position and length'],
        'FRONT.DECLARATION': [
          final ? 'صفحة الإقرار' : 'موضع الإقرار إن وجد',
          final ? 'Declaration sheet' : 'Declaration if included',
        ],
        'FRONT.DECISION': [
          final ? 'صفحة الحكم' : 'تأجيل الحكم إلى ما بعد المناقشة',
          final ? 'Approval sheet' : 'Defer approval until after defence',
        ],
      });
      Object.assign(remedies, {
        'COVER.FIELDS': [
          'أدرج اسم الجامعة والدراسات العليا والكلية واسم البرنامج المختار كاملًا أعلى الغلاف كنص قابل للنسخ.',
          'Include university, graduate studies, faculty and the selected programme in full as searchable text above the title.',
        ],
        'COVER.DEGREE': [
          'اكتب عبارة استكمال متطلبات الدرجة المختارة واسم البرنامج بخط لغة الرسالة العريض بحجم ' +
            degreeSize +
            ' نقطة.',
          'Use the full submission statement, degree and programme in the thesis language, bold ' +
            degreeSize +
            ' pt.',
        ],
        'COVER.TITLE.AR': [
          'اضبط العنوان العربي على Simplified Arabic عريض ' +
            titleSize +
            ' نقطة. ابدأ بعنوان لغة الرسالة.',
          'Use bold Simplified Arabic ' + titleSize + ' pt. Put the thesis language title first.',
        ],
        'COVER.DATE': [
          `اكتب شهر المناقشة وسنتها بخط لغة الرسالة العريض ${settings.date} نقطة.`,
          `Include the defence month and year in the thesis font, bold ${settings.date} pt.`,
        ],
        'FRONT.DECLARATION': [
          'ضع صفحة إقرار واحدة بعد الغلاف مباشرة بعنوان مستقل.',
          'Place a single declaration with its own heading immediately after the cover.',
        ],
        'FRONT.DECISION': final
          ? [
              'ضع نتيجة الحكم الرسمية في الصفحة الثالثة بعد الإقرار وقبل الملخصين.',
              'Place the official approval on page 3 after the declaration and before the abstracts.',
            ]
          : [
              'احذف صفحة الحكم من نسخة ما قبل المناقشة واترك الصفحة الثالثة فارغة.',
              'Defer approval and leave page 3 blank before defence.',
            ],
        'BODY.LEADING':
          language === 'AR'
            ? [
                'اضبط نمط المتن على تباعد مفرد وراجع سطور الفقرات المتتابعة.',
                'Use single spacing in the Arabic body and check successive lines.',
              ]
            : [
                'اضبط تباعد المتن الإنجليزي على سطر ونصف.',
                `Use ${settings.spacing} line spacing in the English body.`,
              ],
        'BODY.PARAGRAPH': [
          `اضبط ${settings.paragraphGap} نقاط قبل الفقرة و${settings.paragraphGap} بعدها واحذف الأسطر الفارغة. صدّر مع وسوم الفقرات.`,
          `Set ${settings.paragraphGap} pt before and after each paragraph. Remove blank lines and export with paragraph tags.`,
        ],
        'REF.GAP': [
          'اترك سطرًا واحدًا بين المرجع والذي يليه.',
          'Leave one line between consecutive references.',
        ],
        'FRONT.DEDICATION': [
          'ضع الإهداء في صفحة واحدة بعد الملخصين وقبل الشكر والفهارس.',
          'Keep the dedication on one page after the abstracts and before acknowledgements and lists.',
        ],
        'FRONT.ACK': [
          'اجعل الشكر في صفحة واحدة بعد الإهداء وقبل الفهارس.',
          'Keep acknowledgements on a single page after the dedication and before the contents.',
        ],
        'ABSTRACT.ORDER': [
          'ابدأ بالملخص بلغة الرسالة في الصفحة الرابعة ثم الترجمة في الخامسة.',
          'Place the thesis-language abstract on page 4 and the translation on page 5.',
        ],
      });
    }
    for (const [id, r] of rows) {
      if (r.locked || r.state === 'fail') continue;
      if (labels[id]) r.title = t(...labels[id]);
      if (remedies[id]) r.guidance = r.note = t(...remedies[id]);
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
    for (const [id, [title, fix]] of Object.entries(editionRules(language, profile.style, t))) {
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
    profileKind: profile?.kind,
    source: math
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
            'IUG thesis guide · ' +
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
