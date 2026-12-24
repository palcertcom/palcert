// Use only a loopback build, with synthetic document data and an intercepted API.
import { chromium } from 'playwright';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { example } from '../apps/web/formatting-pilot/src/pdf.mjs';

const origin = 'http://127.0.0.1:18789';
const bytes = Buffer.from(await example().arrayBuffer());
const version = {
  id: 'v1',
  documentId: 'doc',
  originalFilename: 'sample.pdf',
  sizeBytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex'),
  detectedFormat: 'PDF',
  status: 'READY',
};
const check = {
  id: 'sample',
  documentId: 'doc',
  documentVersionId: 'v1',
  documentVersionNumber: 1,
  documentName: 'رسالة تجريبية',
  documentFormat: 'PDF',
  pdfDocument: { textLayer: 'NATIVE_TEXT', tagged: false, imageOnlyPages: 0, pageCount: 5 },
  determination: 'NON_COMPLIANT',
  status: 'COMPLETED',
  organizationName: 'جامعة الاختبار',
  standardName: 'تنسيق الرسائل',
  standardVersionLabel: '1.6',
  standardCode: 'TEST',
  standardVersionId: 'std',
  score: null,
  counts: {
    totalRules: 2,
    passedRules: 1,
    failedRules: 1,
    totalViolations: 1,
    blockingFailures: 1,
    notApplicableRules: 0,
    reviewRequiredRules: 0,
    indeterminateRules: 0,
  },
  reportId: 'r',
  currentRunId: 'run',
  legacyFree: true,
  billing: null,
  createdAt: new Date().toISOString(),
  completedAt: new Date().toISOString(),
};
const rules = [
  {
    id: '1',
    ruleCode: 'MARGIN',
    outcome: 'FAIL',
    severity: 'MAJOR',
    blocking: true,
    titleAr: 'هامش الصفحة',
    guidanceAr: 'راجع الهامش',
    totalViolationCount: 1,
    returnedViolationCount: 1,
    violations: [{ id: 'one', page: 5, expectedValue: '30', actualValue: '20' }],
  },
  {
    id: '2',
    ruleCode: 'SIZE',
    outcome: 'PASS',
    severity: 'MINOR',
    totalViolationCount: 0,
    violations: [],
  },
];
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ acceptDownloads: true });
page.setDefaultTimeout(16000);
const errors = [];
let uploaded = 0,
  created = 0;
page.on('pageerror', (error) => errors.push(error.message));
page.on('console', (m) => {
  if (
    m.type() === 'error' &&
    /Content Security|MIME type|Failed to fetch dynamically/.test(m.text())
  )
    errors.push(m.text());
});
await page.route('**/*', async (route) => {
  const req = route.request();
  const url = new URL(req.url());
  if (url.origin !== origin) {
    errors.push(url.origin);
    return route.abort();
  }
  if (url.pathname === '/test-source')
    return route.fulfill({ body: bytes, contentType: 'application/pdf' });
  if (url.pathname === '/test-save') {
    assert.equal(req.method(), 'PUT');
    assert.equal(req.postDataBuffer().subarray(0, 5).toString(), '%PDF-');
    uploaded++;
    return route.fulfill({ status: 200, body: '' });
  }
  if (!url.pathname.startsWith('/api/')) return route.continue();
  const path = url.pathname.replace('/api/v1', '');
  const ok = (json) => route.fulfill({ json });
  if (path === '/users/me')
    return ok({
      id: 'user',
      email: 'sample@example.test',
      displayName: 'Tester',
      permissions: [],
      roles: [],
      emailVerified: true,
    });
  if (path === '/organizations') return ok([]);
  if (path === '/catalogue/organizations')
    return ok([{ id: 'org', displayName: 'Demo', standardCount: 1 }]);
  if (path === '/catalogue/organizations/org/document-types')
    return ok([{ id: 'type', name: 'Test', standardCount: 1 }]);
  if (path === '/catalogue/document-types/type/standards')
    return ok([
      {
        id: 'standard',
        code: 'REF1.EN.APA7.PDF.CE',
        nameAr: 'تجربة',
        nameEn: 'Demo',
        versionLabel: '1.6',
        ruleCount: 1,
      },
    ]);
  if (path === '/documents' && req.method() === 'POST') {
    created++;
    return ok({ id: 'copy' });
  }
  if (path === '/documents/copy/versions')
    return ok({
      version: { id: 'v2' },
      upload: { method: 'PUT', url: origin + '/test-save', headers: {} },
    });
  if (path === '/documents/copy/versions/v2/finalize')
    return ok({ id: 'v2', documentId: 'copy', status: 'SCANNING' });
  if (path === '/documents')
    return ok({
      items: [{ id: 'doc', displayName: 'sample', latestVersion: version }],
      nextCursor: null,
    });
  if (path === '/documents/doc/versions/v1') return ok(version);
  if (path === '/documents/doc/versions/v1/download-authorization')
    return ok({ method: 'GET', url: origin + '/test-source' });
  if (req.method() !== 'GET') {
    errors.push(path);
    return route.abort();
  }
  if (path === '/checks/sample') return ok(check);
  if (path === '/checks/sample/report')
    return ok({
      id: 'r',
      checkId: 'sample',
      checkRunId: 'run',
      reportHash: 'a'.repeat(64),
      evaluationHash: 'b'.repeat(64),
      createdAt: check.createdAt,
    });
  if (path === '/checks/sample/results') return ok({ items: rules, nextCursor: null });
  return route.fulfill({
    status: 403,
    json: { error: { code: 'PERMISSION_DENIED', message: 'Test only' } },
  });
});
async function download(button, min = 1) {
  const [event] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const data = await readFile(await event.path());
  assert.equal(data.subarray(0, 5).toString(), '%PDF-');
  const count = Number(/\/Count (\d+)/.exec(data.toString('latin1'))?.[1]);
  assert.ok(count >= min);
  console.log(event.suggestedFilename(), count);
}
try {
  await page.goto(origin + '/ar/checks/new');
  await page.locator('#document').selectOption('doc');
  await page.locator('form.pc-wizard-step button[type=submit]').click();
  await page.locator('#organization').selectOption('org');
  await page.locator('#documentType').selectOption('type');
  await page.locator('form.pc-wizard-step button[type=submit]').click();
  await page.locator('#pdf-language').selectOption('EN');
  await page.locator('#pdf-style').selectOption('APA7');
  await page.locator('#standard').selectOption('standard');
  await page.getByText('فحص تنسيق هذه النسخة').click();
  await page.locator('#apply').waitFor();
  await page.getByText(/تدقيق المراجع • الإنجليزية/).waitFor();
  await download(page.locator('#download'), 2);
  await page.getByText('إغلاق فحص التنسيق').click();
  await page.goto(origin + '/ar/checks/sample');
  await page.getByText('فحص تنسيق هذه النسخة').click();
  await page.locator('#apply').waitFor();
  await download(page.locator('#download'), 2);
  await page.locator('#apply').click();
  await download(page.locator('#saveCopy'));
  await download(page.locator('#download'));
  assert.equal(created, 0);
  await page.getByText('حفظ النسخة المصححة كمستند جديد').click();
  await page.locator('a[href="/ar/documents/copy"]').waitFor();
  assert.equal(uploaded, 1);
  check.documentFormat = 'DOCX';
  check.pdfDocument = null;
  await page.reload();
  await download(page.getByText('تنزيل تقرير فحص المعيار PDF'));
  assert.equal(await page.getByText('فحص تنسيق هذه النسخة').count(), 0);
  assert.deepEqual(errors, []);
  console.log('PASS integrated PDF, correction, separate save, combined report and Word report');
} catch (error) {
  console.error(
    errors,
    (
      await page
        .locator('main')
        .first()
        .innerText()
        .catch(() => '')
    ).slice(0, 900),
  );
  throw error;
} finally {
  await browser.close();
}
