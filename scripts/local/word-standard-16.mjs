// Derive a draft only from the reviewed, immutable portable 1.5 package.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  buildPortableStandardPackage,
  readPortableStandardPackage as read,
  serializePortableStandardPackage as serialize,
} from '../../packages/contracts/dist/standards/portable.js';
import { propertySupportEntry } from '../../packages/contracts/dist/analysis/property-support.js';
import { fixCapabilityFor } from '../../packages/contracts/dist/smartfix/capability.js';

const [src, out, faculty = 'الهندسة', programme = 'هندسة الحاسوب'] = process.argv.slice(2);
const profile = JSON.parse(
  execFileSync(
    'python',
    [
      '-c',
      'import json,sys; from app.docx.iug_citations import citation_profile; print(json.dumps(citation_profile(*sys.argv[1:])))',
      faculty,
      programme,
      'en',
    ],
    {
      encoding: 'utf8',
      cwd: fileURLToPath(new URL('../../services/document-engine/', import.meta.url)),
    },
  ),
);
assert(
  profile.status === 'GUIDE_IDENTIFIED' && profile.expectedStyle === 'APA_7',
  'Unresolved or incompatible English programme. A different guide needs its own standard.',
);
const source = read(readFileSync(src, 'utf8'));
assert(
  source.ok &&
    source.packageHash ===
      'sha256:56830667beb9468ee6229d46e1113a0ee9d3ab6a70da840d7a324c03d8b5a28f',
  'Unexpected source. Review the base version first.',
);
const base = source.package;
const rules = [];
const guide = 'IUG English thesis specifications 1–4';
const element = (elementType, property) => ({ kind: 'ELEMENT', elementType, property });
const doc = (property) => ({ kind: 'DOCUMENT', property });
const num = (number) => ({ type: 'NUMBER', number });
const str = (text) => ({ type: 'STRING', text });
const yes = { type: 'BOOLEAN', boolean: true };
function add(
  ruleCode,
  category,
  scope,
  titleEn,
  titleAr,
  expected = yes,
  unit = null,
  operator = 'EQUALS',
  blocking = true,
  originReference = guide,
  autofix = 'NONE',
) {
  rules.push({
    ruleCode,
    category,
    scope,
    evaluationMode: 'DETERMINISTIC',
    titleEn,
    titleAr,
    expected,
    unit,
    operator,
    blocking,
    severity: blocking ? 'MAJOR' : 'MINOR',
    autofix,
    origin: 'ORGANIZATION_POLICY',
    originReference,
    displayOrder: rules.length + 1,
    tolerance: null,
    descriptionEn: null,
    descriptionAr: null,
    guidanceEn: null,
    guidanceAr: null,
  });
}
// Do not carry sample-only style IDs, hanging indents, forced headers or list resets into the correction plan.
const retained =
  /^(MARGINS\.(TOP|BOTTOM|RIGHT|LEFT)|PAGE\.(HEIGHT|WIDTH)|FOOTER\.ALIGNMENT|TOC\.PRESENT|BODY\.PARAGRAPH\.FONT\.(SIZE|FAMILY)|SPACING\.PARAGRAPH\.(BEFORE|LINESPACING|LINESPACINGMODE)|HEADING[123]\.(BOLD|FONT\.SIZE)|HEADING1\.ALIGNMENT)$/;
for (const old of base.rules.filter((r) => retained.test(r.ruleCode))) {
  const r = structuredClone(old);
  if (r.scope.elementType === 'PARAGRAPH') {
    const k = r.scope.property;
    r.scope.property = 'body' + k[0].toUpperCase() + k.slice(1);
  }
  if (r.unit === 'MILLIMETRE') {
    r.expected = num(Math.round(r.expected.number));
    r.tolerance = 0.1;
  }
  r.blocking = true;
  r.severity = 'MAJOR';
  r.displayOrder = rules.length + 1;
  r.originReference = guide;
  r.guidanceAr = null;
  r.guidanceEn = null;
  rules.push(r);
}
add(
  'BODY.SPACING.AFTER',
  'SPACING',
  element('PARAGRAPH', 'bodySpacingAfter'),
  'Six points after prose paragraphs',
  'ست نقاط بعد فقرات المتن',
  num(6),
  'POINT',
  'EQUALS',
  true,
  guide,
  'SAFE',
);
add(
  'EQUATION.SIZE',
  'EQUATIONS',
  element('EQUATION', 'equationRunSize'),
  'Explicit equation run size from 9 to 12 pt',
  'حجم الخط الصريح في المعادلات من 9 إلى 12 نقطة',
  { type: 'NUMBER_RANGE', min: 9, max: 12 },
  'POINT',
  'BETWEEN',
  false,
);
add(
  'TABLE.CELL.SIZE',
  'TABLES',
  element('PARAGRAPH', 'tableCellFontSize'),
  'Table text between 9 and 12 pt',
  'حجم نص الجدول من 9 إلى 12 نقطة',
  { type: 'NUMBER_RANGE', min: 9, max: 12 },
  'POINT',
  'BETWEEN',
);
add(
  'PAGE.THIRD.BLANK',
  'PAGINATION',
  doc('referenceThirdPageBlank'),
  'Blank third page in reference layout',
  'فراغ الصفحة الثالثة في العرض المرجعي',
  yes,
  null,
  'EQUALS',
  true,
  'PalCert pre-defence policy',
);
add(
  'PAGE.SEQUENCE',
  'PAGINATION',
  doc('referenceNumberingContinuous'),
  'Reference folios in Roman and decimal order',
  'تسلسل الترقيم الروماني والعددي في العرض المرجعي',
);
add(
  'CHAPTER.START',
  'PAGINATION',
  doc('referenceChaptersStartPage'),
  'Chapter starts on a fresh reference page',
  'بدء الفصل في صفحة مرجعية جديدة',
);
add(
  'INDEX.BOOKMARKS',
  'TABLE_OF_CONTENTS',
  doc('indexBookmarksResolved'),
  'Index links resolve to unique bookmarks',
  'وجهات روابط الفهارس موجودة وفريدة',
);
add(
  'INDEX.PAGES',
  'TABLE_OF_CONTENTS',
  doc('referenceIndexPagesMatch'),
  'Printed index numbers match reference targets',
  'تطابق أرقام الفهارس مع صفحات وجهاتها المرجعية',
);
for (const [kind, label, ar, position] of [
  ['TABLE', 'Table', 'الجدول', 'BEFORE'],
  ['FIGURE', 'Figure', 'الشكل', 'AFTER'],
]) {
  add(
    kind + '.INDEX',
    'TABLE_OF_CONTENTS',
    doc('listOf' + label + 'sPresent'),
    label + ' index field',
    'وجود فهرس ' + (kind === 'TABLE' ? 'الجداول' : 'الأشكال'),
  );
  add(
    kind + '.POSITION',
    'CAPTIONS',
    element(kind, 'captionPosition'),
    label + ' caption ' + position.toLowerCase() + ' object',
    'عنوان ' + ar + (position === 'BEFORE' ? ' أعلاه' : ' أسفله'),
    str(position),
  );
  add(
    kind + '.CHAPTER',
    'CAPTIONS',
    element(kind, 'captionChapterMatches'),
    label + ' chapter prefix',
    'رقم الفصل في تسمية ' + ar,
  );
  add(
    kind + '.SEQUENCE',
    'CAPTIONS',
    element(kind, 'captionSequenceMatches'),
    label + ' numbering within chapter',
    'تسلسل أرقام ' + ar + ' داخل الفصل',
  );
}
add(
  'CAPTION.SIZE',
  'CAPTIONS',
  element('CAPTION', 'fontSize'),
  'Caption size 12 pt',
  'حجم خط التسمية 12 نقطة',
  num(12),
  'POINT',
);
add(
  'CAPTION.LEFT',
  'CAPTIONS',
  element('CAPTION', 'paragraphAlignment'),
  'Left aligned captions',
  'محاذاة عناوين الجداول والأشكال إلى اليسار',
  str('LEFT'),
);
for (const [l, ar] of [
  ['EN', 'الإنجليزي'],
  ['AR', 'العربي'],
]) {
  const section = (property) => ({
    kind: 'SECTION',
    sectionKey: 'THESIS_EN_ABSTRACT_' + l,
    property,
  });
  add(
    'ABSTRACT.' + l + '.PRESENT',
    'ABSTRACT',
    section('abstractPresent'),
    l + ' abstract present',
    'وجود الملخص ' + ar,
  );
  add(
    'ABSTRACT.' + l + '.PAGES',
    'ABSTRACT',
    section('abstractPageCount'),
    l + ' abstract within one reference page',
    'الملخص ' + ar + ' في صفحة مرجعية واحدة',
    num(1),
    'PAGES',
    'LESS_THAN_OR_EQUAL',
  );
  if (l === 'AR')
    add(
      'ABSTRACT.AR.WORDS',
      'ABSTRACT',
      section('abstractWordCount'),
      'At least 200 words in Arabic abstract',
      'الملخص العربي لا يقل عن 200 كلمة',
      num(200),
      'WORDS',
      'GREATER_THAN_OR_EQUAL',
    );
}
add(
  'CITATION.WORD.STYLE',
  'CITATIONS',
  doc('declaredBibliographyStyle'),
  'Declared Word bibliography style only',
  'نمط Word المعلن فقط لتخصص ' + profile.program,
  str(profile.expectedStyle),
  null,
  'EQUALS',
  false,
  'IUG graduate directory - ' + profile.faculty + ' - ' + profile.program,
);
add(
  'CITATION.SOURCE',
  'CITATIONS',
  element('CITATION', 'nativeSourceResolved'),
  'Native citations resolve to stored sources',
  'ارتباط الاستشهادات الأصلية بمصادر Word',
  yes,
  null,
  'EQUALS',
  false,
  'PalCert native citation evidence',
);
for (const r of rules) {
  const entry = propertySupportEntry(r.scope.property);
  assert(entry && ['EXACT', 'DERIVED'].includes(entry.docx.support), r.ruleCode);
  if (
    r.autofix === 'SAFE' &&
    !fixCapabilityFor(r.scope.kind, r.scope.property, r.scope.elementType)
  )
    r.autofix = 'NONE';
}
const draft = buildPortableStandardPackage(
  {
    source: { ...base.source, versionStatus: 'DRAFT', versionLabel: '1.6' },
    schema: base.schema,
    standard: {
      ...base.standard,
      descriptionEn:
        'Check the selected programme before use. Reference pagination may differ from Word.',
      descriptionAr:
        'مسودة ' + profile.program + '. راجع التخصص قبل الاستخدام. ترقيم مرجعي قد يختلف عن Word.',
    },
    documentType: base.documentType,
    version: { ...base.version, versionLabel: '1.6' },
    rules,
  },
  new Date('2026-12-22T13:00:00Z'),
);
const output = serialize(draft);
const checked = read(output);
assert(checked.ok, JSON.stringify(checked.error));
for (const r of checked.rules) assert(r.definition, JSON.stringify(r));
writeFileSync(out, output, { flag: 'wx' });
console.log({
  rules: rules.length,
  blocking: rules.filter((r) => r.blocking).length,
  safe: rules.filter((r) => r.autofix === 'SAFE').length,
  hash: checked.packageHash,
});
