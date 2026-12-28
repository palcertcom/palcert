import { AppError, PalCertErrorCode } from '@palcert/contracts';
import type { TenantClient } from '../../../infrastructure/tenant/tenant-prisma.service';

type Fields = Record<string, unknown>;
function object(v: unknown): v is Fields {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
const choices: Record<string, string[]> = {
  kind: ['custom', 'math', 'thesis', 'legacy'],
  language: ['AR', 'EN'],
  style: ['APA7', 'CHICAGO18NB', 'OTHER'],
  degree: ['MASTER', 'PHD'],
  frontStyle: ['ARABIC', 'ROMAN', 'roman', 'DECIMAL'],
  digitStyle: ['WESTERN', 'EASTERN', 'PERSIAN'],
  bodyStart: ['CHAPTER_OR_INTRO', 'CHAPTER', 'INTRO'],
  bracketStyle: ['SQUARE', 'ROUND'],
  numberAlignment: ['LEFT', 'RIGHT', 'CENTER'],
  captionAlignment: ['LEFT', 'RIGHT', 'CENTER'],
};
export function policyReference(spec: Fields | undefined, code: string) {
  if (!spec) return code;
  if (spec['kind'] === 'math') return '';
  return 'REF1.' + String(spec['language']) + '.' + String(spec['style']) + '.PDF';
}
function invalid(path: string): never {
  throw new AppError(PalCertErrorCode.RULE_SCHEMA_INVALID, {
    message: 'Invalid PDF policy field: ' + path,
    details: { issues: [{ path, message: 'Invalid PDF policy field' }] },
  });
}
// Exact schema from the database. Expressions, arbitrary selectors, missing
// fields and extra properties are rejected, including in nested rules.
export function validatePdfPolicy(spec: Fields, templates: Fields) {
  const lang = spec['language'];
  if (lang !== 'AR' && lang !== 'EN') invalid('language');
  if (Buffer.byteLength(JSON.stringify(spec)) > 92000) invalid('spec');
  function walk(value: unknown, template: unknown, path: string, key: string): void {
    if (object(template)) {
      if (!object(value) || Object.keys(value).length !== Object.keys(template).length)
        invalid(path);
      for (const [k, v] of Object.entries(template)) {
        if (!Object.hasOwn(value, k)) invalid(path + '.' + k);
        walk(value[k], v, path + '.' + k, k);
      }
    } else if (typeof value !== typeof template) invalid(path);
    else if (typeof value === 'string') {
      if (
        value.length > 1200 ||
        value.includes('\u0000') ||
        (!['programme', 'issuer', 'reviewAr', 'reviewEn'].includes(key) && !value.trim()) ||
        (Object.hasOwn(choices, key) && !choices[key]?.includes(value))
      )
        invalid(path);
    } else if (typeof value === 'number') {
      const integer = [
        'startAt',
        'frontFrom',
        'declarationPage',
        'approvalPage',
        'reservedPage',
        'abstractFirst',
        'abstractSecond',
        'arabicAbstractMinimum',
      ].includes(key);
      if (
        !Number.isFinite(value) ||
        value > 10000 ||
        value < (key === 'chapterOffset' ? -100 : integer ? 1 : 0) ||
        (integer && !Number.isInteger(value))
      )
        invalid(path);
    }
  }
  walk(spec, templates[lang], 'spec', '');
  const p = spec['params'] as Record<string, number>;
  for (const [min, max] of [
    ['lineMin', 'lineMax'],
    ['cellMin', 'cellMax'],
    ['refGapMin', 'refGapMax'],
  ] as const)
    if (Number(p[min]) > Number(p[max])) invalid(min);
}
export async function pdfTemplates(tx: TenantClient): Promise<Fields> {
  const [row] = await tx.$queryRaw<
    { templates: Fields }[]
  >`SELECT app_pdf_rule_templates() AS templates`;
  if (!row) throw new Error('No PDF policy templates');
  return row.templates;
}
export async function readPdfPolicy(
  tx: TenantClient,
  organizationId: string,
  standardVersionId: string,
) {
  const [row] = await tx.$queryRaw<
    { spec: Fields }[]
  >`SELECT spec FROM standard_pdf_policies WHERE organization_id=${organizationId}::uuid AND standard_version_id=${standardVersionId}::uuid`;
  return row ? { organizationId, standardVersionId, spec: row.spec } : null;
}
