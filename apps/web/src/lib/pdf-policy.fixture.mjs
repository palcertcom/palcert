// Test only. Read the same data that PostgreSQL installs for historical versions.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compileSettings } from '../../formatting-pilot/src/standard-settings.mjs';
import * as guide from '../../formatting-pilot/src/guide.mjs';
import * as audit from '../../formatting-pilot/src/edition-audit.mjs';
import * as digital from '../../formatting-pilot/src/digital.mjs';
const sql = readFileSync(
  resolve(
    process.cwd().endsWith('web') ? '../..' : '.',
    'packages/database/prisma/migrations/20261228000100_versioned_pdf_rules/migration.sql',
  ),
  'utf8',
);
const templates = JSON.parse(sql.split('$catalog$')[1]);
export const owner = String(sql.match(/current_organization_id','([^']+)'/)[1]);
const data = [
  ...sql.matchAll(
    /\('([a-f0-9-]{36})','([^']+)','(AR|EN)','([^']+)','([^']+)','([^']+)','([^']*)'\)/gu,
  ),
];
/** @type {Record<string,string>} */
export const standards = Object.fromEntries(data.map((m) => [m[1], m[2]]));
export function binding(code, standardVersionId, version = '1.7') {
  const row = data.find((m) => m[2] === code);
  if (!row || !['1.6', '1.7'].includes(version)) return undefined;
  const [, standardId, , language, style, degree, kind, programme] = row;
  if (version === '1.6' && (kind === 'math' || style === 'CHICAGO18NB')) return undefined;
  const spec = JSON.parse(JSON.stringify(templates[language]));
  Object.assign(spec, { degree, style, kind: version === '1.6' ? 'legacy' : kind });
  spec.params.programme = programme;
  spec.params.issuer = 'Islamic University of Gaza|الجامعة الإسلامية بغزة';
  for (const [id, r] of Object.entries(spec.rules)) {
    r.enabled = true;
    r.standalone =
      version === '1.6' && code === 'REF1.EN.APA7.PDF.IUG.PHD.ENG' && sql.includes("'" + id + "'");
  }
  return {
    organizationId: owner,
    standardId: String(standardId),
    standardVersionId,
    version,
    code,
    spec,
  };
}
function settings(code = '') {
  const selected =
    binding(code, 'sample')?.spec.params || templates[code === 'AR' ? 'AR' : 'EN'].params;
  return compileSettings({
    ...selected,
    issuer: 'Islamic University of Gaza|الجامعة الإسلامية بغزة',
  });
}
export const pageAudit = (pages, lang) => audit.pageAudit(pages, lang, settings(lang));
export const referenceTypography = () => audit.referenceTypography(settings());
export const captionSide = (c, p) => guide.captionSide(c, p, settings());
export const guideChecks = (p, s, c) => guide.guideChecks(p, s, c, settings(c));
export const guidePage = (lines, s, h, c, ink = []) =>
  guide.guidePage(lines, s, h, c, ink, settings(c));
export const spacing = (p, l) => guide.spacing(p, l, settings(l));
export const digitalChecks = (p, s, c, r) => digital.digitalChecks(p, s, c, r, settings(c));
export const observePage = (items, v, s, p, raw, c = undefined, ink = undefined, t = undefined) =>
  digital.observePage(items, v, s, p, raw, c, ink, t, settings(c));
