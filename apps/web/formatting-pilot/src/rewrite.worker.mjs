import { PDFDocument, PDFDict, PDFName, PDFArray, PDFRawStream } from './pdf-lib.mjs';
const name = PDFName.of;
const blocked = [
  'AcroForm',
  'Perms',
  'ByteRange',
  'DocMDP',
  'XFA',
  'JS',
  'JavaScript',
  'EmbeddedFiles',
  'RichMediaContent',
  'AA',
  'Launch',
  'Collection',
  'EF',
  'XRefStm',
];
function guard(doc) {
  if (doc.isEncrypted || doc.context.trailerInfo.Encrypt) throw new Error('PROTECTED');
  const visited = new Set();
  function walk(v) {
    if (!v || visited.has(v)) return;
    visited.add(v);
    if (v instanceof PDFRawStream) walk(v.dict);
    if (v instanceof PDFArray) for (const child of v.asArray()) walk(child);
    if (!(v instanceof PDFDict)) return;
    for (const key of blocked) if (v.has(name(key))) throw new Error('PROTECTED');
    const type = v.get(name('Type'))?.toString();
    const action = v.get(name('S'))?.toString();
    if (
      type === '/Sig' ||
      type === '/DocTimeStamp' ||
      ['/Launch', '/JavaScript', '/SubmitForm', '/ImportData', '/GoToR'].includes(action)
    )
      throw new Error('PROTECTED');
    for (const [, child] of v.entries()) walk(child);
  }
  for (const [, v] of doc.context.enumerateIndirectObjects()) walk(v);
}
globalThis.onmessage = async ({ data: { input, plan, total } }) => {
  try {
    const doc = await PDFDocument.load(input, {
      updateMetadata: false,
      throwOnInvalidObject: true,
    });
    guard(doc);
    if (doc.getPageCount() !== total) throw new Error('SOURCE');
    for (const m of plan) {
      if (m.page === 3) throw new Error('RESERVED');
      const page = doc.getPage(m.page - 1);
      if (
        ![m.x, m.y].every(Number.isInteger) ||
        Math.abs(m.x) > 71 ||
        Math.abs(m.y) > 50 ||
        page.getRotation().angle !== 0 ||
        page.node.Annots()?.size()
      )
        throw new Error('GEOMETRY');
      const box = page.getMediaBox(),
        crop = page.getCropBox();
      if (
        box.x !== 0 ||
        box.y !== 0 ||
        ['x', 'y', 'width', 'height'].some((k) => box[k] !== crop[k])
      )
        throw new Error('GEOMETRY');
      // A shared Contents array must never move another page.
      const contents = page.node.Contents();
      if (contents instanceof PDFArray)
        page.node.set(name('Contents'), contents.clone(doc.context));
      page.translateContent(m.x / 2.5, -m.y / 2.5);
    }
    const bytes = await doc.save({
      updateFieldAppearances: false,
      addDefaultPage: false,
      useObjectStreams: false,
    });
    if (bytes.length > 50 * 1024 * 1024) throw new Error('LIMIT');
    globalThis.postMessage({ bytes }, [bytes.buffer]);
  } catch (e) {
    globalThis.postMessage({ error: e.message === 'PROTECTED' ? 'PROTECTED' : 'UNSAFE' });
  }
};
