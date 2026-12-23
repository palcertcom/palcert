// Run after the integrated web asset build. All requests are intercepted in memory.
import { chromium } from 'playwright';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const web = createRequire(new URL('../apps/web/package.json', import.meta.url));
const { zipSync, strToU8 } = web('fflate');
const { PDFDocument } = web('pdf-lib');
const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const para = (text) => '<w:p><w:r><w:t>' + text + '</w:t></w:r></w:p>';
const text = [
  'A test (Morgan, 2020).',
  'References',
  'Morgan, A. (2020). Example title. Example Press.',
];
function docx(lines, notes = false) {
  const anchor = notes ? '<w:p><w:r><w:footnoteReference w:id="3"/></w:r></w:p>' : '';
  return zipSync({
    'word/document.xml': strToU8(
      '<w:document xmlns:w="' +
        ns +
        '"><w:body>' +
        anchor +
        lines.map(para).join('') +
        '</w:body></w:document>',
    ),
    'word/footnotes.xml': strToU8(
      '<w:footnotes xmlns:w="' +
        ns +
        '"><w:footnote w:id="3">' +
        para('Anna Morgan, Example title, 21.') +
        '</w:footnote></w:footnotes>',
    ),
  });
}
const source = await PDFDocument.create();
const page1 = source.addPage();
text.forEach((line, i) => page1.drawText(line, { x: 40, y: 700 - i * 27, size: 12 }));
const browser = await chromium.launch({ headless: true });
const origin = 'http://127.0.0.1:18789';
const blocked = [];
try {
  const page = await browser.newPage();
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname === '/')
        return route.fulfill({
          body: '<!doctype html><html lang="ar"></html>',
          contentType: 'text/html',
        });
      if (/^\/check-layout\/[a-z.-]+\.mjs$/.test(url.pathname))
        return route.fulfill({
          body: await readFile(new URL('../apps/web/public' + url.pathname, import.meta.url)),
          contentType: 'text/javascript',
        });
    }
    blocked.push(url.origin);
    return route.abort();
  });
  await page.goto(origin);
  const inspect = async (bytes, format, style) =>
    page.evaluate(
      async (data) => {
        const { inspectReferences } = await import('/check-layout/reference-reader.mjs');
        return inspectReferences(
          new window.File([new Uint8Array(data.bytes)], 'sample'),
          data.format,
          data.style,
          new window.AbortController().signal,
        );
      },
      { bytes: Array.from(bytes), format, style },
    );
  const report = await inspect(docx(text), 'DOCX', 'APA7');
  assert.equal(report.matches, 1);
  assert.equal(JSON.stringify(report).includes('Morgan'), false);
  assert.equal((await inspect(docx(text, true), 'DOCX', 'CHICAGO18NB')).matches, 1);
  assert.equal(
    (
      await inspect(
        docx(['(حسن، ٢٠٢٠)', 'المراجع', 'حسن، أحمد. (2020). عمل تجريبي. دار النشر.']),
        'DOCX',
        'APA7',
      )
    ).matches,
    1,
  );
  assert.equal((await inspect(await source.save(), 'PDF', 'APA7')).matches, 1);
  await assert.rejects(
    inspect(zipSync({ 'word/document.xml': strToU8('<!DOCTYPE bad><bad/>') }), 'DOCX', 'APA7'),
    /XML/,
  );
  assert.deepEqual(blocked, []);
  console.log('PASS synthetic DOCX, Arabic, notes, PDF, XML rejection, no external requests');
} finally {
  await browser.close();
}
