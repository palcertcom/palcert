// Run against a local, production-mode web build. No API or credentials needed.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = 'http://127.0.0.1:18789';
const org = {
  id: 'demo',
  displayName: 'جامعة الاختبار',
  type: 'UNIVERSITY',
  verificationStatus: 'VERIFIED',
};
const subject = 'تنسيق أطروحات الدكتوراه في هندسة الحاسوب باللغة العربية وفق قواعد التوثيق';
const standard = {
  id: 'standard',
  nameAr: subject,
  nameEn: 'Arabic doctoral dissertation formatting and citation requirements',
  code: 'REF1.AR.APA7.PDF.IUG.PHD.ENGINEERING.COMPUTER',
  documentTypeName: 'Doctoral dissertation',
  documentTypeId: 'type',
  versionCount: 3,
  publishedVersionLabel: '1.6',
};
const user = {
  id: 'u1',
  displayName: 'حساب تجريبي',
  email: 'demo@example.test',
  permissions: [
    'document:read:self',
    'check:read:self',
    'balance:read:self',
    'admin:email-settings:read',
    'admin:email-settings:manage',
    'admin:email-settings:test',
  ],
  roles: [],
  emailVerified: true,
};
const responses = new Map([
  ['/users/me', user],
  [
    '/admin/email-settings',
    {
      provider: 'DISABLED',
      enabled: false,
      sendingDomain: 'example.test',
      fromEmail: 'no-reply@example.test',
      fromName: 'PalCert',
      replyToEmail: null,
      authVerificationEnabled: true,
      authPasswordResetEnabled: true,
      authInvitationEnabled: true,
      workflowEmailEnabled: true,
      deliveryTrackingEnabled: true,
      apiKeyConfigured: false,
      apiKeyDisplayHint: null,
      webhookSecretConfigured: false,
      webhookSecretDisplayHint: null,
      encryptionAvailable: false,
      isDefault: true,
      warnings: [],
      environment: 'test (localhost)',
      updatedAt: null,
      updatedByUserId: null,
    },
  ],
  [
    '/documents',
    {
      items: [
        {
          id: 'doc1',
          displayName: subject,
          latestVersion: null,
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
      nextCursor: null,
    },
  ],
  [
    '/checks',
    {
      items: [
        {
          id: 'test1',
          documentName: subject,
          standardName: standard.nameEn,
          standardVersionLabel: '1.6',
          organizationName: org.displayName,
          determination: null,
          status: 'RUNNING',
          billing: null,
          legacyFree: true,
        },
      ],
      nextCursor: null,
    },
  ],
  [
    '/organizations',
    [
      {
        organization: org,
        membershipId: 'm1',
        membershipStatus: 'ACTIVE',
        roles: ['ORGANIZATION_OWNER'],
      },
    ],
  ],
  ['/organizations/demo', org],
  [
    '/organizations/demo/certificates/demo',
    {
      id: 'demo',
      certificateNumber: 'DEMO-01',
      revokedAt: null,
      validUntil: null,
      standardName: subject,
      standardVersionLabel: '1.6',
      documentTypeName: 'Thesis',
      technicalResult: 'PASS',
      institutionDecision: 'APPROVED',
    },
  ],
  ['/organizations/demo/certificates/demo/events', []],
  ['/notifications/unread-count', { unread: 0 }],
  [
    '/organizations/demo/standards',
    {
      items: [
        standard,
        {
          ...standard,
          id: 'draft',
          code: 'DEMO.DRAFT',
          versionCount: 0,
          publishedVersionLabel: null,
        },
      ],
      nextCursor: null,
    },
  ],
  [
    '/organizations/demo/document-types',
    {
      items: [
        {
          id: 'type',
          name: 'Doctoral dissertation',
          nameAr: subject,
          systemCategory: 'OTHER',
          standardCount: 3,
          status: 'ACTIVE',
        },
      ],
      nextCursor: null,
    },
  ],
]);
const browser = await chromium.launch({
  ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
});
const errors = [];
try {
  for (const locale of ['ar', 'en']) {
    for (const mobile of [true, false]) {
      const context = await browser.newContext({
        viewport: { width: mobile ? 390 : 1280, height: 844 },
        hasTouch: mobile,
        isMobile: mobile,
        serviceWorkers: 'block',
      });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => errors.push(e.message));
      await context.route('**/*', (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin || req.method() !== 'GET') {
          errors.push(req.method() + ' ' + url.pathname);
          return route.abort();
        }
        if (!url.pathname.startsWith('/api/')) return route.continue();
        const path = url.pathname.replace('/api/v1', '');
        if (!responses.has(path)) {
          errors.push(path);
          return route.fulfill({ status: 404, json: {} });
        }
        return route.fulfill({ json: responses.get(path) });
      });
      await page.goto(origin + '/' + locale + '/organizations/demo/standards');
      const row = page.locator('.pc-table-stack tbody tr').first();
      await row.waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (locale === 'ar') {
        assert.match(await row.evaluate((e) => getComputedStyle(e).fontFamily), /Cairo/);
        assert(
          await page.evaluate(() =>
            Array.from(document.fonts).some(
              (f) => f.family.includes('Cairo') && f.status === 'loaded',
            ),
          ),
        );
      }
      const nav = page.locator('.pc-app-sidebar');
      const rail = page.locator('.pc-app-rail');
      const toggle = page.locator('.pc-sidebar-toggle');
      const details = row.locator('.pc-row-toggle');
      async function fits(label) {
        const widths = await page.evaluate(() =>
          Array.from(
            document.querySelectorAll(
              'html, .pc-table-responsive, .pc-app-topbar, .pc-app-sidebar, #org-certificate-status .pc-status, [data-testid=email-settings-form] .pc-hint',
            ),
          )
            .filter((e) => e.scrollWidth > e.clientWidth + 1)
            .map((e) => [e.className, e.scrollWidth, e.clientWidth]),
        );
        assert.deepEqual(widths, [], label);
      }
      for (const width of mobile ? [320, 390, 430, 768, 1024] : [1025, 1280, 1440, 1920]) {
        await page.setViewportSize({ width, height: 888 });
        await fits(locale + width);
        if (width === 390 || width === 1280) {
          const title = row.locator('[data-primary] a');
          assert(
            await title.evaluate(
              (e) =>
                e.scrollWidth > e.clientWidth && getComputedStyle(e).textOverflow === 'ellipsis',
            ),
          );
          await details.click();
          assert(await title.evaluate((e) => e.scrollWidth <= e.clientWidth + 1));
          await details.click();
        }
        assert.equal(await row.locator('[data-primary]').isVisible(), true);
        assert.equal(await row.locator('[data-summary]').isVisible(), true);
        if (width < 768) {
          assert.equal(await row.locator('code').isVisible(), false);
          await details.tap();
          await row.locator('code').waitFor();
          assert.equal(await row.locator('code').textContent(), standard.code);
          assert.equal(await page.locator('.pc-row-toggle[aria-expanded=true]').count(), 1);
          await fits('expanded ' + width);
          await details.tap();
        }
        if (width <= 1024) {
          await page.locator('.pc-menu-toggle').tap();
          await nav.waitFor();
          const group = nav.locator('.pc-nav-section').first();
          await group.tap();
          assert.equal(await group.getAttribute('aria-expanded'), 'false');
          await group.tap();
          await page.keyboard.press('Escape');
          await nav.waitFor({ state: 'hidden' });
          assert(
            await page.locator('.pc-menu-toggle').evaluate((e) => e === document.activeElement),
          );
        } else {
          const before = await row.boundingBox();
          await toggle.click();
          assert.equal(await rail.getAttribute('data-compact'), 'true');
          assert((await row.boundingBox()).width > before.width);
          const link = nav.locator('.pc-nav-link[aria-current=page]').first();
          assert(await link.getAttribute('title'));
          const code = row.locator('code');
          await code.hover();
          assert.equal(await code.evaluate((e) => e.closest('[title]')?.title), standard.code);
          await details.focus();
          await page.keyboard.press('Enter');
          assert.equal(await details.getAttribute('aria-expanded'), 'true');
          await fits('icons ' + width);
          await details.click();
          await toggle.click();
        }
        console.log(locale, width, 'OK');
      }
      await page.emulateMedia({ media: 'print' });
      assert(await row.locator('code').isVisible());
      assert(!(await details.isVisible()));
      await page.emulateMedia({ media: 'screen' });
      for (const route of [
        'organizations/demo/document-types',
        'documents',
        'checks',
        'admin/email-settings',
        'organizations/demo/certificates/demo',
        'login',
        'verify',
      ]) {
        await page.goto(origin + '/' + locale + '/' + route);
        if (route === 'admin/email-settings')
          await page.locator('[data-testid=email-settings-form] .pc-hint code').waitFor();
        else if (route === 'organizations/demo/certificates/demo')
          await page.locator('#org-certificate-status .pc-status').waitFor();
        else if (['login', 'verify'].includes(route)) await page.locator('h1').first().waitFor();
        else await row.waitFor();
        await page.evaluate(() => document.fonts.ready);
        for (const width of mobile ? [320, 360, 390, 768] : [1025, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await fits(route + ' ' + locale + ' ' + width);
        }
        console.log(locale, mobile ? 'touch' : 'desktop', route, 'OK');
      }
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
