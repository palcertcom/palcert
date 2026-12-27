// @vitest-environment node
import { expect, it } from 'vitest';
import * as lib from 'pdf-lib';
import { imagePDF } from '../../formatting-pilot/src/pdf.mjs';
import { extractSheets } from './report-pages';

it('preserves every JPEG byte and page order from the archived A4 writer', async () => {
  const images = [3, 9, 5].map((n) => ({
    width: 1240,
    height: 1754,
    data: new Uint8Array([255, 216, n, 255, 217]),
  }));
  const sheets = await extractSheets(imagePDF(images), lib);
  expect(sheets).toHaveLength(3);
  for (const [i, sheet] of sheets.entries()) {
    expect(sheet.type).toBe('image/jpeg');
    expect(new Uint8Array(await sheet.arrayBuffer())).toEqual(images[i]?.data);
  }
});

it('rejects empty output and stops if any page has a different layout', async () => {
  await expect(extractSheets(imagePDF([]), lib)).rejects.toThrow();
  const doc = await lib.PDFDocument.load(
    await imagePDF([{ width: 1240, height: 1754, data: new Uint8Array([1]) }]).arrayBuffer(),
  );
  doc.addPage([595.28, 841.89]);
  await expect(extractSheets(new Blob([new Uint8Array(await doc.save())]), lib)).rejects.toThrow();
});
