import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  auditSection,
  accountReport,
  checkReferences,
  pdfSource,
  storePdf,
  verifiedSource,
} from '../check-layout';
import {
  checksApi,
  documentsApi,
  type CheckReportMetadataResponse,
  type CheckResponse,
  type CheckRuleResultResponse,
  type DocumentVersionResponse,
  type DownloadAuthorizationResponse,
} from '../api-client';
const check = {
  id: 'check',
  organizationId: 'origin',
  standardId: 'standard',
  standardVersionId: 'edition',
  currentRunId: 'run',
  reportId: 'r',
  status: 'COMPLETED',
  documentName: 'Test',
  organizationName: 'Example',
  standardCode: 'REF1.AR.CHICAGO18NB.HISTORY',
  standardName: 'History',
  standardVersionLabel: '1.6',
  documentVersionNumber: 2,
  documentFormat: 'DOCX',
  determination: 'NON_COMPLIANT',
  counts: {
    totalRules: 2,
    failedRules: 1,
    passedRules: 0,
    totalViolations: 2,
    notApplicableRules: 0,
    reviewRequiredRules: 1,
    indeterminateRules: 1,
    blockingFailures: 1,
  },
} as CheckResponse;
const report = {
  id: 'r',
  checkId: 'check',
  checkRunId: 'run',
  reportHash: 'a'.repeat(64),
  createdAt: '2026-01-01T00:00:00Z',
} as CheckReportMetadataResponse;
const rule = {
  id: '1',
  ruleCode: 'TEST',
  outcome: 'FAIL',
  totalViolationCount: 2,
  violations: [{ page: 7 }],
} as CheckRuleResultResponse;
const version = {
  id: 'v',
  documentId: 'doc',
  status: 'READY',
  detectedFormat: 'PDF',
  sha256: 'b'.repeat(64),
  sizeBytes: 2,
} as DocumentVersionResponse;
const signal = () => new AbortController().signal;
afterEach(() => {
  vi.restoreAllMocks();
});
describe('unified report', () => {
  it('fetches every page and separates review and sample evidence', async () => {
    vi.spyOn(checksApi, 'report').mockResolvedValue(report);
    const results = vi
      .spyOn(checksApi, 'results')
      .mockResolvedValueOnce({ items: [rule], nextCursor: 'c' })
      .mockResolvedValueOnce({
        items: [{ ...rule, id: '2', outcome: 'INDETERMINATE', requiresReview: true }],
        nextCursor: null,
      });
    const pdf = await accountReport(check);
    expect(results).toHaveBeenLastCalledWith('check', { limit: 100, cursor: 'c' });
    expect(pdf.findings).toHaveLength(1);
    expect(pdf.review).toHaveLength(1);
    expect(pdf.findings[0]?.fix).toContain('عيّنة');
    expect(pdf.profile).toContain('الحواشي');
    expect(pdf.verdict).toBe('fail');
  });
  it('rejects results for another run', async () => {
    vi.spyOn(checksApi, 'report').mockResolvedValue({ ...report, checkRunId: 'other' });
    await expect(accountReport(check)).rejects.toThrow('REPORT');
  });
  it('never exports an incomplete or duplicated set', async () => {
    vi.spyOn(checksApi, 'report').mockResolvedValue(report);
    vi.spyOn(checksApi, 'results')
      .mockResolvedValueOnce({ items: [rule], nextCursor: null })
      .mockResolvedValueOnce({ items: [rule, rule], nextCursor: null });
    await expect(accountReport(check)).rejects.toThrow('INCOMPLETE');
    await expect(accountReport(check)).rejects.toThrow('RESULTS');
  });
});
describe('isolated PDF copy', () => {
  it('rejects another version before requesting file access', async () => {
    vi.spyOn(documentsApi, 'version').mockResolvedValue({ ...version, id: 'other' });
    await expect(pdfSource('doc', 'v', signal())).rejects.toThrow('VERSION');
  });
  it('refuses third-party grants and mismatched local sizes', async () => {
    vi.spyOn(documentsApi, 'version').mockResolvedValue(version);
    vi.spyOn(documentsApi, 'downloadAuthorization').mockResolvedValue({
      method: 'GET',
      url: 'https://example.invalid/test',
    } as DownloadAuthorizationResponse);
    await expect(pdfSource('doc', 'v', signal())).rejects.toThrow('ORIGIN');
    await expect(pdfSource('doc', 'v', signal(), new File(['x'], 'file.pdf'))).rejects.toThrow(
      'SOURCE',
    );
  });
  it('blocks empty saves before creating a document', async () => {
    const create = vi.spyOn(documentsApi, 'create');
    await expect(
      storePdf(new Blob([], { type: 'application/pdf' }), 'new', signal()),
    ).rejects.toThrow('PDF');
    expect(create).not.toHaveBeenCalled();
  });
});

describe('reference audit source and identity', () => {
  it('refuses another version, profile or format in the supplement', () => {
    const audit = {
      checkId: check.id,
      organizationId: check.organizationId,
      standardId: check.standardId,
      standardVersionId: check.standardVersionId,
      versionId: 'one',
      standardCode: check.standardCode,
      style: 'CHICAGO18NB',
      format: 'DOCX',
      entries: 0,
      linked: 0,
      checked: 0,
      matches: 0,
      findings: [],
      review: [],
      details: [],
    };
    const original = { ...check, documentVersionId: 'one' };
    expect(auditSection(original, audit).verdict).toBe('review');
    for (const changes of [
      { versionId: 'two' },
      { organizationId: 'other' },
      { standardId: 'another' },
      { standardVersionId: 'new' },
      { style: 'APA6' },
      { checkId: 'second' },
      { standardCode: 'OTHER' },
      { format: 'PDF' },
    ])
      expect(() => auditSection(original, { ...audit, ...changes })).toThrow('BINDING');
  });
  it('never infers an institutional style or reads a file for an unknown guide', async () => {
    const version = vi.spyOn(documentsApi, 'version');
    await expect(
      checkReferences(
        { ...check, documentVersionId: 'one', standardCode: 'REF1.AR.OTHER.PHD' },
        signal(),
      ),
    ).rejects.toThrow('PROFILE');
    expect(version).not.toHaveBeenCalled();
  });
  it('refuses a PDF substitution for a Word version', async () => {
    vi.spyOn(documentsApi, 'version').mockResolvedValue(version);
    await expect(verifiedSource('doc', 'v', 'DOCX', signal())).rejects.toThrow('VERSION');
  });
});
