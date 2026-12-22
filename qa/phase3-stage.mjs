// Run from the repository root. Only generated PDFs and a loopback stage are allowed.
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import { example } from '../apps/web/formatting-pilot/src/pdf.mjs';

const origin = 'http://127.0.0.1:18787';
const server = spawn(
  process.env.PHASE3_PYTHON || 'python3',
  ['phase3_stage.py', resolve(process.argv[2]), '--port', '18787'],
  {
    cwd: 'services/document-engine',
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8', PYTHONDONTWRITEBYTECODE: '1' },
  },
);
let browser;
try {
  const [line] = await Promise.race([once(server.stdout, 'data'), once(server, 'exit')]);
  const password = String(line).match(/password ([\w-]{40,})/)?.[1];
  assert.ok(password);
  let response;
  for (let attempt = 0; attempt < 60 && !response; attempt++) {
    response = await fetch(origin, { signal: AbortSignal.timeout(2000) }).catch(() => null);
    if (!response) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(response?.status, 401);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ httpCredentials: { username: 'stage', password, origin } });
  const results = [];
  const requests = [];
  await page.route('**/*', (route) =>
    new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
  );
  page.on('request', (request) => {
    if (request.method() === 'POST') requests.push(request.url());
  });
  page.on('response', (response) => {
    if (response.url().includes('/inspect/')) results.push(response.json());
  });
  page.setDefaultTimeout(20000);
  await page.goto(origin);
  const sample = Buffer.from(await example().arrayBuffer());
  async function upload(bytes, lang, connected) {
    await page.setInputFiles('#file', {
      name: 'synthetic.pdf',
      mimeType: 'application/pdf',
      buffer: bytes,
    });
    assert.equal(await page.isChecked('#engineConsent'), false);
    if (connected) await page.check('#engineConsent');
    await page.selectOption('#language', lang);
    await page.click('#run');
    await page.waitForSelector('#result:not([hidden]),#error:not([hidden])');
    assert.equal(await page.isVisible('#error'), false, await page.innerText('#error'));
  }
  async function download(id) {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click(id)]);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    const data = Buffer.concat(chunks);
    assert.equal(data.subarray(0, 5).toString(), '%PDF-');
    return data;
  }
  await upload(sample, 'en', false);
  assert.equal(requests.length, 0);
  await page.click('#reset');
  await upload(sample, 'en', true);
  assert.deepEqual(requests, [origin + '/inspect/en']);
  const first = await results[0];
  assert.equal(first.pages, 5);
  assert.equal(first.profile, 'IUG_EN_PDF_LAYOUT_V1');
  assert.ok(first.issues.FOOTER_OFFSET.includes(5));
  assert.ok(first.issues.VISIBLE_INSET.includes(5));
  assert.deepEqual([first.checked, first.matched], [2, 2]);
  assert.match(await page.innerText('#details'), /محرك PalCert/);
  await download('#download');
  await page.click('#apply');
  await page.waitForSelector('#comparison:not([hidden]),#error:not([hidden])');
  assert.equal(await page.isVisible('#error'), false, await page.innerText('#error'));
  const fixed = await download('#saveCopy');
  await download('#download');
  const second = await results[1];
  assert.notEqual(first.sha256, second.sha256);
  assert.ok(!second.issues.FOOTER_OFFSET);
  assert.ok(!second.issues.VISIBLE_INSET);
  assert.deepEqual([second.checked, second.matched], [2, 2]);
  await page.click('#reset');
  await upload(fixed, 'en', true);
  assert.deepEqual(await results[2], second);
  await page.click('#reset');
  await upload(sample, 'ar', true);
  assert.equal((await results[3]).profile, 'IUG_AR_PDF_LAYOUT_V1');
  await page.click('#reset');
  await page.route('**/inspect/en', (route) => route.abort());
  await page.setInputFiles('#file', {
    name: 'failure.pdf',
    mimeType: 'application/pdf',
    buffer: sample,
  });
  await page.check('#engineConsent');
  await page.selectOption('#language', 'en');
  await page.click('#run');
  await page.waitForSelector('#error:not([hidden])');
  assert.equal(await page.isVisible('#result'), false);
  process.stdout.write(
    'PASS private stage: local, upload, report, correction, recheck, download, replay, Arabic route, fail closed.\n',
  );
} finally {
  await browser?.close();
  server.kill();
}
