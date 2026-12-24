import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
const local = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pkg = dirname(require.resolve('pdfjs-dist/package.json'));
if (require('pdfjs-dist/package.json').version !== '6.2.108')
  throw new Error('Install pdfjs-dist@6.2.108 in the pilot directory');
const integrated = process.argv[2] === '--integrated';
const target = integrated
  ? resolve(local, '../public/check-layout')
  : resolve(process.argv[2] || resolve(local, '../public/formatting-pilot'));
await mkdir(target, { recursive: true });
for (const file of [
  ...(integrated ? [] : ['index.html', 'engine.mjs']),
  'style.css',
  'app.mjs',
  'analyze.mjs',
  'report.mjs',
  'pdf.mjs',
  'placement.mjs',
  'rewrite.worker.mjs',
]) {
  await copyFile(resolve(local, 'src', file), resolve(target, file));
}
for (const file of ['pdf.min.mjs', 'pdf.worker.min.mjs']) {
  await copyFile(resolve(pkg, 'legacy/build', file), resolve(target, file));
}
await copyFile(resolve(pkg, 'LICENSE'), resolve(target, 'PDFJS-LICENSE.txt'));

const writer = dirname(require.resolve('pdf-lib/package.json'));
if (require('pdf-lib/package.json').version !== '1.17.1') throw new Error('Install pdf-lib@1.17.1');
await copyFile(resolve(writer, 'dist/pdf-lib.esm.min.js'), resolve(target, 'pdf-lib.mjs'));
await copyFile(resolve(writer, 'LICENSE.md'), resolve(target, 'PDF-LIB-LICENSE.txt'));

// No public pilot HTML, example route or loopback comparison endpoint.
// Only build-time markup goes into the template. User data uses textContent.
if (integrated) {
  const zip = resolve(dirname(require.resolve('fflate')), '..');
  await copyFile(resolve(zip, 'esm/browser.js'), resolve(target, 'fflate.mjs'));
  await copyFile(resolve(zip, 'LICENSE'), resolve(target, 'FFLATE-LICENSE.txt'));
  for (const file of ['reference-audit.mjs', 'reference-reader.mjs']) {
    await copyFile(resolve(local, 'src', file), resolve(target, file));
  }
  const html = await readFile(resolve(local, 'src/index.html'), 'utf8');
  const fragment = html.match(/<main>[\s\S]*?<\/main>/)?.[0];
  if (!fragment || /<script|on\w+=/i.test(fragment)) throw new Error('Invalid report template');
  await writeFile(
    resolve(target, 'panel.mjs'),
    'export const panel = ' + JSON.stringify(fragment) + ';\n',
  );
}
