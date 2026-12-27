import type * as PdfLib from 'pdf-lib';

// The pinned table renderer embeds one full-page JPEG (/R) on each A4 sheet.
// Use its exact bytes, without reflowing HTML, re-encoding or changing the
// archived renderer. Only ever pass the locally generated report here.
export async function reportPages(pdf: Blob): Promise<Blob[]> {
  const path = '/check-layout/pdf-lib.mjs';
  const lib: typeof PdfLib = await import(/* webpackIgnore: true */ path);
  return extractSheets(pdf, lib);
}

export async function extractSheets(pdf: Blob, lib: typeof PdfLib) {
  const doc = await lib.PDFDocument.load(await pdf.arrayBuffer(), { updateMetadata: false });
  const pages = doc.getPages();
  if (!pages.length || pages.length > 200) throw Error('REPORT_PAGES');
  return pages.map((page) => {
    const { width, height } = page.getSize();
    const objects = page.node.Resources()?.lookup(lib.PDFName.of('XObject'), lib.PDFDict);
    const image = objects?.lookup(lib.PDFName.of('R'));
    if (
      width !== 595.28 ||
      height !== 841.89 ||
      !objects ||
      objects.keys().length !== 1 ||
      !(image instanceof lib.PDFRawStream) ||
      image.dict.get(lib.PDFName.of('Filter')) !== lib.PDFName.of('DCTDecode')
    )
      throw Error('REPORT_LAYOUT');
    return new Blob([new Uint8Array(image.getContents())], { type: 'image/jpeg' });
  });
}
