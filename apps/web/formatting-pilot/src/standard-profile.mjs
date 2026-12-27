import { owner, standards, editions, formats } from './standard-settings.mjs';

// The server supplies identity from the check or the verified archived
// snapshot. Never trust a posted organisation name or a user-authored code.
// UNIQUE (standard_id,version_label) identifies the historical edition.
// The actual version UUID must also match at every scan handoff.
export function versionKey(target) {
  const parts = [
    target?.organizationId,
    target?.standardId,
    target?.standardVersionId,
    target?.code,
    target?.version,
  ];
  return parts.every((p) => typeof p === 'string' && p.trim().length > 0)
    ? JSON.stringify(parts)
    : null;
}

export function standardProfile(target) {
  if (
    !versionKey(target) ||
    target.organizationId !== owner ||
    !Object.hasOwn(standards, target.standardId) ||
    standards[target.standardId] !== target.code ||
    !Object.hasOwn(editions, target.version)
  )
    return null;
  const edition = editions[target.version];
  const math = target.code.startsWith('IUG.PDF.');
  const [, language, style] = target.code.split('.');
  if (math ? !edition.math : edition.excludedStyles.includes(style)) return null;
  return {
    kind: math ? 'math' : 'thesis',
    language: math ? null : language,
    style: math ? null : style,
    legacy: edition.legacy,
    settings: math ? null : formats[language],
  };
}

// REF1 denotes an optional, portable bibliography classification. A foreign
// copy of a reserved institution profile must not opt in via that namespace.
export function referenceCode(target) {
  const code = target?.code;
  if (typeof code !== 'string') return '';
  return /(?:^|\.)IUG(?:\.|$)/.test(code) && !standardProfile(target) ? '' : code;
}
