// @vitest-environment node
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { submissionReviewApi, submissionsApi } from './api-client';
import { submittedReport, type Revision } from './submitted-report';
import { checklist } from '../../formatting-pilot/src/checklist.mjs';

vi.mock('./unified-check', () => ({
  engine: async () => ({
    measure: async () => ({}),
    checklist,
    tablePDF: async () => new Blob(['pdf']),
  }),
}));

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const documentBytes = 'synthetic';
const technical = { determination: 'NON_COMPLIANT', totalRules: 2, passedRules: 0, failedRules: 1 };
const original = {
  organization: { organizationId: 'org', displayName: 'University' },
  checkId: 'original',
  document: { format: 'PDF', sha256: sha(documentBytes), documentVersionId: 'v1' },
  evaluationHash: 'evaluation',
  generatedAt: '2026-12-01T00:00:00Z',
  standard: {
    standardId: 's',
    standardVersionId: 'sv',
    code: 'TEST',
    versionLabel: '1.7',
    contentHash: 'guide',
  },
  determination: technical.determination,
  counts: technical,
  ruleResults: [
    {
      ruleCode: 'WIDTH',
      titleAr: 'العرض',
      titleEn: 'Width',
      outcome: 'FAIL',
      truncated: true,
      totalViolationCount: 8,
      counts: { indeterminateFacts: 0 },
      violations: [{ page: 3 }],
    },
    {
      ruleCode: 'OMIT',
      outcome: 'NOT_APPLICABLE',
      counts: { indeterminateFacts: 0 },
      violations: [],
    },
  ],
};
const bytes = JSON.stringify(original);
const common = {
  id: 'earlier',
  revisionNumber: 1,
  documentFormat: 'PDF',
  evidenceHash: 'evidence',
  documentSha256: sha(documentBytes),
  evaluationHash: 'evaluation',
  reportHash: sha(bytes),
  standard: {
    standardId: 's',
    standardVersionId: 'sv',
    standardCode: 'TEST',
    standardVersionLabel: '1.7',
    standardContentHash: 'guide',
  },
  technical,
};
const author = {
  ...common,
  processingStatus: 'READY',
  checkId: 'original',
  documentVersionId: 'v1',
} as Revision;
const reviewer = { ...common, isCurrent: false } as Revision;
const grant = (name: string) => ({
  method: 'GET' as const,
  filename: name,
  url: 'https://local.test/' + name,
  expiresAt: 'later',
});
function setup(report = bytes, doc = documentBytes) {
  vi.stubGlobal('window', { location: { origin: 'https://local.test' } });
  vi.stubGlobal('crypto', webcrypto);
  const fetch = vi.fn(async (url: URL) => new Response(url.pathname === '/report' ? report : doc));
  vi.stubGlobal('fetch', fetch);
  for (const api of [submissionReviewApi, submissionsApi]) {
    vi.spyOn(api, 'report').mockResolvedValue(grant('report'));
    vi.spyOn(api, 'document').mockResolvedValue(grant('document'));
  }
  return fetch;
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const load = (r: Revision, locale: 'ar' | 'en' = 'en') =>
  submittedReport(
    r,
    'isCurrent' in r ? { reviewer: true, organizationId: 'org' } : { reviewer: false },
    locale,
    new AbortController().signal,
    () => {},
  );
it.each(['ar', 'en'] as const)(
  'uses only previously submitted evidence on both sides in %s',
  async (locale) => {
    const fetch = setup();
    const first = await load(author, locale);
    const second = await load(reviewer, locale);
    expect(first.report).toEqual(second.report);
    expect(first.report.passed).toBe(false);
    expect(first.report.items).toHaveLength(1);
    expect(first.report.items[0]?.title).toBe(locale === 'ar' ? 'العرض' : 'Width');
    expect(first.report.items[0]?.note).toContain('3');
    expect(first.report.items[0]?.note).toContain('8');
    expect(submissionsApi.report).toHaveBeenCalledWith('earlier');
    expect(submissionReviewApi.document).toHaveBeenCalledWith('org', 'earlier');
    expect(submissionReviewApi.report).toHaveBeenCalledWith('org', 'earlier');
    expect(fetch).toHaveBeenCalledWith(
      expect.any(URL),
      expect.objectContaining({ credentials: 'omit', cache: 'no-store', redirect: 'error' }),
    );
  },
);
it('presents insufficient evidence identically for both audiences without changing the stored digest', async () => {
  const archived = JSON.stringify({
    ...original,
    ruleResults: [
      ...original.ruleResults.slice(0, 1),
      {
        ...original.ruleResults[1],
        outcome: 'INDETERMINATE',
        ruleCode: 'CUSTOM',
        guidanceAr: 'تحقق من العنوان.',
      },
    ],
  });
  setup(archived);
  const reportHash = sha(archived);
  const owner = await load({ ...author, reportHash }, 'ar');
  const staff = await load({ ...reviewer, reportHash }, 'ar');
  expect(owner.report).toEqual(staff.report);
  expect(owner.report.reportDigest).toBe(reportHash);
  expect(owner.report.totals).toEqual({ pass: 0, fail: 2 });
  expect(owner.report.items[1]).toMatchObject({
    state: 'fail',
    note: expect.stringContaining('تحقق من العنوان.'),
  });
});
it('does not request a document after a report mismatch', async () => {
  setup(bytes + ' ');
  await expect(load(author)).rejects.toThrow('DIGEST');
  expect(submissionsApi.document).not.toHaveBeenCalled();
});
it('rejects replacement of the submitted PDF', async () => {
  setup(bytes, 'different');
  await expect(load(reviewer)).rejects.toThrow('DIGEST');
});
it('never falls back to the private check when reviewer access is refused', async () => {
  setup();
  vi.mocked(submissionReviewApi.report).mockRejectedValue(new Error('DENIED'));
  await expect(load(reviewer)).rejects.toThrow('DENIED');
  expect(submissionsApi.report).not.toHaveBeenCalled();
  expect(submissionReviewApi.document).not.toHaveBeenCalled();
});
it('refuses unready, cross-origin and mixed-revision data', async () => {
  const fetch = setup();
  await expect(load({ ...author, evidenceHash: null } as Revision)).rejects.toThrow('UNAVAILABLE');
  vi.mocked(submissionsApi.report).mockResolvedValueOnce({
    ...grant('report'),
    url: 'https://other.test',
  });
  await expect(load(author)).rejects.toThrow('ORIGIN');
  expect(fetch).not.toHaveBeenCalled();
  await expect(load({ ...author, evaluationHash: 'unrelated' })).rejects.toThrow('MISMATCH');
  expect(submissionsApi.document).not.toHaveBeenCalled();
});
it('binds the revision to the receiving institution', async () => {
  setup();
  await expect(
    submittedReport(
      reviewer,
      { reviewer: true, organizationId: 'other' },
      'ar',
      new AbortController().signal,
      () => {},
    ),
  ).rejects.toThrow('TENANT');
  expect(submissionReviewApi.document).not.toHaveBeenCalled();
});

// The signed snapshot stays immutable. On reopening a historical submission,
// both audiences use this pinned revision of the shared PDF projection.
it('pins the measurement and table implementation for the submitted edition', () => {
  const hash = createHash('sha256');
  for (const name of [
    'analyze',
    'checklist',
    'digital',
    'edition-audit',
    'guide',
    'iug-16',
    'pdf-structure',
    'pdf',
    'reference-audit',
    'reference-reader',
    'report',
    'standard-profile',
    'standard-settings',
    'table-pdf',
    'unified',
  ]) {
    hash.update(
      readFileSync(new URL('../../formatting-pilot/src/' + name + '.mjs', import.meta.url), 'utf8')
        .replaceAll('\r\n', '\n')
        .trim(),
    );
  }
  expect(hash.digest('hex')).toBe(
    '71660a4b3a2e387ae3a4b4e9429c87cbaf55bcaa6320ab6f3a15b9c23bd3a70b',
  );
});
