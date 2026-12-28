// Fixtures emulate an authenticated check and its own measurement, never an
// implicit fallback inside production code. Cross-tenant tests use the raw API.
import { owner, standards } from './pdf-policy.fixture.mjs';
import { binding } from './pdf-policy.fixture.mjs';
import { versionKey } from '../../formatting-pilot/src/standard-profile.mjs';
import { checklist } from '../../formatting-pilot/src/checklist.mjs';

export function withEdition<T extends { code: string; version: string }>(fixture: T) {
  const standardId =
    Object.entries(standards).find(([, code]) => code === fixture.code)?.[0] ?? 'other';
  return {
    ...fixture,
    pdfPolicy: binding(
      fixture.code,
      'version-' + standardId + '-' + fixture.version,
      fixture.version,
    ),
    organizationId: owner,
    standardId,
    standardVersionId: 'version-' + standardId + '-' + fixture.version,
  };
}
export function measuredChecklist<T extends { code: string; version: string }>(
  input: T,
  scan: unknown,
  locale = 'ar',
) {
  const account = withEdition(input);
  return checklist(account, { ...((scan ?? {}) as object), binding: versionKey(account) }, locale);
}
