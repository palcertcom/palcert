import { checkCode } from '@/lib/standard-profile';
import { profileLabel, referenceProfile } from '@palcert/contracts/standards/reference-profile';
import {
  checksApi,
  documentsApi,
  uploadToStorage,
  type CheckResponse,
  type CheckRuleResultResponse,
} from './api-client';
import { getChecksMessages } from '@/i18n/checks-messages';

const LIMIT = 50 * 1024 * 1024;
const clean = (text: string) => text.replace(/[\u202a-\u202e\u2066-\u2069]/g, '').trim();

export async function fingerprint(file: Blob) {
  const hash = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  return Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('');
}

// Request a short-lived download only on user action. Never use the latest
// version as a substitute for the exact version in the original check.
export async function pdfSource(
  documentId: string,
  versionId: string,
  signal: AbortSignal,
  local?: File,
) {
  return verifiedSource(documentId, versionId, 'PDF', signal, local);
}

export async function verifiedSource(
  documentId: string,
  versionId: string,
  format: 'DOCX' | 'PDF',
  signal: AbortSignal,
  local?: File,
) {
  const v = await documentsApi.version(documentId, versionId);
  if (
    v.id !== versionId ||
    v.documentId !== documentId ||
    v.status !== 'READY' ||
    v.detectedFormat !== format ||
    !v.sha256 ||
    !v.sizeBytes ||
    v.sizeBytes > LIMIT ||
    v.sizeBytes < 1
  )
    throw new Error('VERSION');
  signal.throwIfAborted();
  let file: File;
  if (local) file = local;
  else {
    const grant = await documentsApi.downloadAuthorization(documentId, versionId);
    const url = new URL(grant.url, window.location.origin);
    if (
      grant.method !== 'GET' ||
      url.origin !== window.location.origin ||
      url.username ||
      url.password
    )
      throw new Error('ORIGIN');
    const response = await fetch(url, {
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    if (!response.ok || !response.body) throw new Error('DOWNLOAD');
    const reader = response.body.getReader();
    const bytes = new Uint8Array(v.sizeBytes);
    let offset = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (offset + value.length > bytes.length) throw new Error('LENGTH');
        bytes.set(value, offset);
        offset += value.length;
      }
      if (offset !== bytes.length) throw new Error('LENGTH');
    } finally {
      await reader.cancel().catch(() => {});
    }
    file = new File([bytes], v.originalFilename, {
      type:
        format === 'PDF'
          ? 'application/pdf'
          : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    });
  }
  if (file.size !== v.sizeBytes || (await fingerprint(file)) !== v.sha256.toLowerCase())
    throw new Error('SOURCE');
  signal.throwIfAborted();
  return { file, hash: v.sha256.toLowerCase() };
}

function row(rule: CheckRuleResultResponse) {
  const items = rule.violations ?? [];
  const pages = [...new Set(items.flatMap((v) => (v.page && v.page > 0 ? [v.page] : [])))].sort(
    (a, b) => a - b,
  );
  const place = items.find((v) => v.sectionKey || v.elementType);
  const where = place?.sectionKey ?? place?.elementType;
  const sample = rule.violationsTruncated || items.length < rule.totalViolationCount;
  const guidance = rule.guidanceAr || rule.guidanceEn || 'راجع متطلبات هذه القاعدة في المعيار.';
  const v = items[0];
  const values =
    v?.expectedValue && v.actualValue
      ? ' المطلوب ' +
        v.expectedValue +
        ' ' +
        (v.expectedUnit ?? '') +
        '، المرصود ' +
        v.actualValue +
        ' ' +
        (v.actualUnit ?? '') +
        '.'
      : '';
  return {
    code: rule.ruleCode,
    title: clean(rule.titleAr || rule.titleEn || rule.ruleCode),
    pages,
    location: pages.length
      ? pages.join('، ')
      : clean(
          where
            ? where +
                (place?.ordinal !== undefined && place.ordinal !== null ? ' #' + place.ordinal : '')
            : 'غير محدد',
        ),
    fix: clean(
      guidance +
        values +
        (sample ? ' المواضع المعروضة عيّنة من ' + rule.totalViolationCount + ' مخالفة.' : ''),
    ),
  };
}

// Reuse the server's determination and immutable report identity. Never
// infer compliance from a single page of findings or the local PDF scan.
export async function accountReport(check: CheckResponse, stage?: string) {
  const c = check.counts;
  if (
    check.status !== 'COMPLETED' ||
    !check.reportId ||
    !check.determination ||
    !c ||
    !check.documentFormat
  )
    throw new Error('INCOMPLETE');
  const meta = await checksApi.report(check.id);
  if (
    meta.checkId !== check.id ||
    meta.id !== check.reportId ||
    !meta.reportHash ||
    (check.currentRunId && check.currentRunId !== meta.checkRunId)
  )
    throw new Error('REPORT');
  const rules = new Map<string, CheckRuleResultResponse>();
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const page = await checksApi.results(check.id, { limit: 100, ...(cursor ? { cursor } : {}) });
    for (const r of page.items) {
      if (rules.has(r.id) || rules.size >= c.totalRules) throw new Error('RESULTS');
      rules.set(r.id, r);
    }
    cursor = page.nextCursor;
    if (cursor) {
      if (seen.has(cursor) || !page.items.length) throw new Error('PAGINATION');
      seen.add(cursor);
    }
  } while (cursor);
  const values = Array.from(rules.values());
  const fail = values.filter((r) => r.outcome === 'FAIL');
  if (
    values.length !== c.totalRules ||
    fail.length !== c.failedRules ||
    values.filter((r) => r.outcome === 'PASS').length !== c.passedRules
  )
    throw new Error('INCOMPLETE');
  const review = values.filter(
    (r) =>
      r.outcome !== 'FAIL' && (r.requiresReview || !['PASS', 'NOT_APPLICABLE'].includes(r.outcome)),
  );
  const label = getChecksMessages('ar').determinations[check.determination];
  if (!label) throw new Error('DETERMINATION');
  return {
    account: true,
    rules: values,
    id: check.id,
    hash: meta.reportHash,
    date: meta.createdAt.slice(0, 10),
    name: clean(check.documentName),
    footer: clean(check.organizationName),
    subtitle: [
      stage || 'تقرير فحص المعيار',
      check.documentFormat,
      'نسخة المستند ' + check.documentVersionNumber,
    ].join('  •  '),
    standard: clean(
      check.standardName + ' • ' + check.standardCode + ' • ' + check.standardVersionLabel,
    ),
    verdict:
      check.determination === 'COMPLIANT'
        ? 'pass'
        : check.determination === 'NON_COMPLIANT'
          ? 'fail'
          : 'review',
    headline: label,
    summary:
      'إجمالي القواعد ' +
      c.totalRules +
      '  •  مخالفات ' +
      c.totalViolations +
      '  •  قواعد لا تنطبق ' +
      c.notApplicableRules,
    findings: fail.map(row),
    review: review.map(row),
    metrics: [
      [String(c.passedRules), 'قواعد مستوفاة'],
      [String(c.failedRules), 'قواعد غير مستوفاة'],
      [String(review.length), 'قواعد تحتاج إلى تحقق'],
    ],
    stats: { corrections: [] },
    profile: profileLabel(checkCode(check), 'ar'),
    note: 'المواضع بحسب ما أمكن قياسه. تُعرض أول مقارنة متاحة لكل قاعدة. راجع تفاصيل الفحص لبقية المواضع.',
  };
}

interface ReferenceRow {
  code?: string;
  title: string;
  location: string;
  fix: string;
}
export interface ReferenceAudit {
  checkId: string;
  versionId: string;
  standardCode: string;
  organizationId: string;
  standardId: string;
  standardVersionId: string;
  style: string;
  format: string;
  entries: number;
  linked?: number;
  matches?: number;
  checked?: number;
  findings: ReferenceRow[];
  review: ReferenceRow[];
  details?: ReferenceRow[];
}
export async function checkReferences(
  check: CheckResponse,
  signal: AbortSignal,
  local?: File,
): Promise<ReferenceAudit> {
  const profile = referenceProfile(checkCode(check));
  if (
    !check.organizationId ||
    !check.standardId ||
    !check.standardVersionId ||
    !profile ||
    profile.style === 'OTHER' ||
    check.status !== 'COMPLETED' ||
    !check.documentFormat ||
    !check.documentVersionId
  )
    throw new Error('PROFILE');
  const path = '/check-layout/reference-reader.mjs';
  const [source, reader] = await Promise.all([
    verifiedSource(check.documentId, check.documentVersionId, check.documentFormat, signal, local),
    import(/* webpackIgnore: true */ path),
  ]);
  signal.throwIfAborted();
  const result = await reader.inspectReferences(
    source.file,
    check.documentFormat,
    profile.style,
    signal,
  );
  signal.throwIfAborted();
  return {
    ...result,
    checkId: check.id,
    versionId: check.documentVersionId,
    standardCode: check.standardCode,
    organizationId: check.organizationId,
    standardId: check.standardId,
    standardVersionId: check.standardVersionId,
  };
}

export function auditSection(check: CheckResponse, audit: ReferenceAudit) {
  const profile = referenceProfile(checkCode(check));
  if (
    !check.organizationId ||
    !check.standardId ||
    !check.standardVersionId ||
    !profile ||
    profile.style === 'OTHER' ||
    profile.style !== audit.style ||
    check.id !== audit.checkId ||
    check.documentVersionId !== audit.versionId ||
    check.organizationId !== audit.organizationId ||
    check.standardId !== audit.standardId ||
    check.standardVersionId !== audit.standardVersionId ||
    check.standardCode !== audit.standardCode ||
    check.documentFormat !== audit.format
  )
    throw new Error('BINDING');
  return {
    audit: true,
    verdict: audit.findings.length ? 'fail' : 'review',
    subtitle:
      'فحص إضافي للمراجع • ' +
      profileLabel(checkCode(check), 'ar') +
      ' • ' +
      audit.format +
      ' • نسخة ' +
      check.documentVersionNumber,
    headline: audit.findings.length
      ? 'رُصد تكرار في قائمة المراجع'
      : audit.review.length
        ? 'ملاحظات تتطلب التحقق'
        : 'نتيجة المطابقة الجزئية للمراجع',
    summary:
      'مخالفات ' +
      audit.findings.length +
      ' • ملاحظات ' +
      audit.review.length +
      ' • لا يغيّر هذا الفحص نتيجة المؤسسة.',
    metrics:
      audit.linked !== undefined && !profile.style.startsWith('APA')
        ? [
            [String(audit.entries), 'مداخل مقروءة'],
            [String(audit.linked), 'مداخل لها روابط محتملة'],
            [audit.matches + ' / ' + audit.checked, 'روابط محتملة من المقروء'],
          ]
        : [
            [String(audit.entries), 'مداخل مقروءة'],
            [String(audit.findings.length), 'مخالفات'],
            [String(audit.review.length), 'ملاحظات'],
          ],
    findings: audit.findings,
    review: audit.review,
    details: profile.style.startsWith('APA') ? [] : (audit.details ?? []),
    stats: { corrections: [] },
    note: 'الفحص محلي وجزئي. لا يثبت صحة المصادر أو الامتثال الكامل للدليل.',
    footer: 'PalCert • فحص المراجع التكميلي',
  };
}

export async function reportPdf(
  check: CheckResponse,
  stage?: string,
  audit?: ReferenceAudit,
): Promise<Blob> {
  const report = await accountReport(check, stage);
  const path = '/check-layout/report.mjs';
  const { renderReport } = await import(/* webpackIgnore: true */ path);
  if (audit) return renderReport(auditSection(check, audit), report.name, report.date, [], report);
  return renderReport(report, report.name, report.date);
}

export function downloadPdf(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

// Only explicit saves enter normal quarantine and scanning as a separate
// document. A browser result cannot change a check, its billing or its hash.
export async function storePdf(blob: Blob, name: string, signal: AbortSignal) {
  if (!blob.size || blob.size > LIMIT || blob.type !== 'application/pdf') throw new Error('PDF');
  const sha256 = await fingerprint(blob);
  signal.throwIfAborted();
  const doc = await documentsApi.create(name);
  const { version, upload } = await documentsApi.createVersion(
    doc.id,
    {
      originalFilename: name + '.pdf',
      sizeBytes: blob.size,
      declaredMimeType: 'application/pdf',
      sha256,
    },
    crypto.randomUUID(),
  );
  try {
    signal.throwIfAborted();
    await uploadToStorage(upload, blob, () => {}, signal);
    signal.throwIfAborted();
  } catch (error) {
    await documentsApi.cancel(doc.id, version.id).catch(() => {});
    throw error;
  }
  const result = await documentsApi.finalize(doc.id, version.id);
  if (
    result.documentId !== doc.id ||
    result.id !== version.id ||
    ['REJECTED', 'FAILED', 'UPLOAD_EXPIRED', 'CANCELLED'].includes(result.status)
  )
    throw new Error('UPLOAD');
  return doc.id;
}
