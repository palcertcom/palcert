import { compileSettings } from './standard-settings.mjs';

// No issuer, code or label by itself activates a policy. Bind the authorized
// response to all five fields, including for a historical submission.
function policy(t) {
  const p = t?.pdfPolicy;
  if (
    !p?.spec?.rules ||
    !p.spec.params ||
    !['organizationId', 'standardId', 'standardVersionId', 'code', 'version'].every(
      (k) => typeof t[k] === 'string' && t[k].trim() && t[k] === p[k],
    )
  )
    return null;
  return p.spec;
}
export function versionKey(target) {
  const parts = [
    target?.organizationId,
    target?.standardId,
    target?.standardVersionId,
    target?.code,
    target?.version,
  ];
  return parts.every((p) => typeof p === 'string' && p.trim().length > 0)
    ? JSON.stringify([...parts, !!policy(target)])
    : null;
}
export function standardProfile(target) {
  const spec = policy(target);
  if (!spec) return null;
  const { language, degree, style, kind, rules, params } = spec;
  const math = kind === 'math';
  return {
    kind: math ? 'math' : 'thesis',
    custom: kind === 'custom',
    language: math ? null : language,
    style: math ? null : style,
    legacy: kind === 'legacy',
    rules,
    settings: compileSettings(params),
    mode: math
      ? 'IUG.PDF.' + degree + '.MATH.FRONT'
      : 'REF1.' + language + '.' + style + '.PDF.GUIDE.' + degree + '.DOC',
  };
}
export function referenceCode(target) {
  const selected = standardProfile(target);
  if (selected) return selected.mode;
  const code = target?.code;
  return typeof code === 'string' && !/(?:^|\.)IUG(?:\.|$)/.test(code) ? code : '';
}
