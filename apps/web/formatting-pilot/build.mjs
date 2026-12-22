import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { mkdir, copyFile } from 'node:fs/promises';
const local = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pkg = dirname(require.resolve('pdfjs-dist/package.json'));
if (require('pdfjs-dist/package.json').version !== '6.2.108')
  throw new Error('Install pdfjs-dist@6.2.108 in the pilot directory');
const target = resolve(process.argv[2] || resolve(local, '../public/formatting-pilot'));
await mkdir(target, { recursive: true });
for (const file of [
  'index.html',
  'style.css',
  'app.mjs',
  'engine.mjs',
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
