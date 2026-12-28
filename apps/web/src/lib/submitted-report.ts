import { referenceCode } from '../../formatting-pilot/src/standard-profile.mjs';
import { classifyReport } from './report-classification';
import type { CheckReport } from '@palcert/contracts';
import { referenceProfile } from '@palcert/contracts/standards/reference-profile';
import { getChecksMessages } from '@/i18n/checks-messages';
import type { Locale } from '@/i18n/locales';
import {
  submissionReviewApi,
  submissionsApi,
  type DownloadAuthorizationResponse,
  type OrganizationSubmissionRevisionResponse,
  type SubmissionRevisionResponse,
} from './api-client';
import { fingerprint } from './check-layout';
import { engine } from './unified-check';

export type Revision = SubmissionRevisionResponse | OrganizationSubmissionRevisionResponse;
export type Audience = { reviewer: false } | { reviewer: true; organizationId: string };
const limit = 50 * 1024 * 1024;

// Both endpoints authorize this revision on every open. Never fall back to
// a private check, current document, cached personal scan or local upload.
async function snapshot(
  grant: DownloadAuthorizationResponse,
  digest: string,
  type: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const url = new URL(grant.url, window.location.origin);
  if (
    grant.method !== 'GET' ||
    url.origin !== window.location.origin ||
    url.username ||
    url.password ||
    !/^https?:$/.test(url.protocol)
  )
    throw Error('ORIGIN');
  const response = await fetch(url, {
    signal,
    cache: 'no-store',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    credentials: 'omit',
  });
  if (!response.ok || !response.body) throw Error('SNAPSHOT');
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error('SIZE');
      chunks.push(new Uint8Array(value));
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const file = new File(chunks, grant.filename, { type });
  if (!size || (await fingerprint(file)) !== digest) throw Error('DIGEST');
  signal.throwIfAborted();
  return file;
}

// The archived canonical report is the authority. Adapt the original
// snapshot shapes, including truncated locations, to the shared checklist.
export function snapshotAccount(a: CheckReport, r: Revision, locale: Locale) {
  const { standard: s, document: d, ruleResults: rows } = a;
  const { standard, technical } = r;
  if (
    !a.organization?.organizationId ||
    !s.standardId ||
    !s.standardVersionId ||
    d.format !== 'PDF' ||
    d.sha256 !== r.documentSha256 ||
    a.evaluationHash !== r.evaluationHash ||
    a.determination !== technical.determination ||
    s.standardId !== standard.standardId ||
    s.standardVersionId !== standard.standardVersionId ||
    s.contentHash !== standard.standardContentHash ||
    s.code !== standard.standardCode ||
    s.versionLabel !== standard.standardVersionLabel ||
    ('checkId' in r && (a.checkId !== r.checkId || d.documentVersionId !== r.documentVersionId)) ||
    !Array.isArray(rows) ||
    rows.length !== technical.totalRules ||
    a.counts.totalRules !== rows.length ||
    rows.filter((x) => x.outcome === 'PASS').length !== technical.passedRules ||
    rows.filter((x) => x.outcome === 'FAIL').length !== technical.failedRules
  )
    throw Error('MISMATCH');
  const ar = locale === 'ar';
  const label = getChecksMessages(locale).determinations[a.determination];
  if (!label) throw Error('DETERMINATION');
  return {
    organizationId: a.organization.organizationId,
    standardId: s.standardId,
    standardVersionId: s.standardVersionId,
    rules: rows.map((rule) => ({
      ...rule,
      violationsTruncated: rule.truncated,
      indeterminateFactCount: rule.counts.indeterminateFacts,
    })),
    findings: rows
      .filter((x) => x.outcome === 'FAIL')
      .map((x) => ({
        code: x.ruleCode,
        pages: x.violations.flatMap((v) => (v.page && v.page > 0 ? [v.page] : [])),
      })),
    code: s.code,
    version: s.versionLabel,
    standard: [(ar ? s.nameAr : s.nameEn) || s.code, s.code, s.versionLabel].join(' • '),
    name:
      (ar ? 'التقديم الرسمي • الإصدار ' : 'Official submission • Revision ') +
      r.revisionNumber +
      (ar ? ' • نتيجة المعيار المحفوظة — ' : ' • Recorded standard result — ') +
      label,
    date: a.generatedAt.slice(0, 10),
    id: a.checkId,
    footer: a.organization.displayName,
    verdict:
      a.determination === 'COMPLIANT'
        ? 'pass'
        : a.determination === 'NON_COMPLIANT'
          ? 'fail'
          : 'review',
    mathStage: 'final',
  };
}

export async function submittedReport(
  r: Revision,
  audience: Audience,
  locale: Locale,
  signal: AbortSignal,
  progress: (page: number, count: number) => void,
) {
  if (
    !r.evidenceHash ||
    r.documentFormat !== 'PDF' ||
    (audience.reviewer
      ? !audience.organizationId || !('isCurrent' in r)
      : !('processingStatus' in r) || r.processingStatus !== 'READY')
  )
    throw Error('UNAVAILABLE');
  const request = (kind: 'document' | 'report') =>
    audience.reviewer
      ? submissionReviewApi[kind](audience.organizationId, r.id)
      : submissionsApi[kind](r.id);
  const grant = await request('report');
  const bytes = await snapshot(grant, r.reportHash, 'application/json', signal);
  const archived: CheckReport = JSON.parse(await bytes.text());
  if (audience.reviewer && archived.organization.organizationId !== audience.organizationId)
    throw Error('TENANT');
  const account = { ...snapshotAccount(archived, r, locale), pdfPolicy: grant.pdfPolicy ?? null };
  signal.throwIfAborted();
  const file = await snapshot(
    await request('document'),
    r.documentSha256,
    'application/pdf',
    signal,
  );
  const module = await engine();
  const scan = await module.measure(
    file,
    account.code,
    account.version,
    referenceProfile(referenceCode(account)),
    signal,
    progress,
    account,
  );
  signal.throwIfAborted();
  const report = {
    ...classifyReport(module.checklist(account, scan, locale), locale),
    reportDigest: r.reportHash,
  };
  return { report, make: () => module.tablePDF(report) };
}
