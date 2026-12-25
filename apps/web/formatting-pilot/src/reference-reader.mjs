import { structuredText } from './pdf-structure.mjs';
// Read only visible evidence. Never resolve package relationships or external URLs.
import { auditReferences } from './reference-audit.mjs';

const wordNamespaces = new Set([
  'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  'http://purl.oclc.org/ooxml/wordprocessingml/main',
]);
const parts = new Set(['word/document.xml', 'word/footnotes.xml', 'word/endnotes.xml']);

function readXml(bytes, tag) {
  const xml = new globalThis.TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error('XML');
  const root = new globalThis.DOMParser().parseFromString(xml, 'application/xml').documentElement;
  if (root.localName !== tag || !wordNamespaces.has(root.namespaceURI)) throw new Error('PART');
  return root;
}
function elements(node, name) {
  return Array.from(node.getElementsByTagNameNS(node.namespaceURI, name));
}
function visible(node) {
  // Do not combine a textbox, a deleted revision or hidden run with body text.
  return (
    !node.closest('del,moveFrom,txbxContent') &&
    !node.parentElement?.getElementsByTagNameNS(node.namespaceURI, 'vanish').length
  );
}
function paragraph(p) {
  return elements(p, 't')
    .filter(visible)
    .map((n) => n.textContent)
    .join('')
    .trim();
}

export async function readWord(bytes, signal) {
  const { unzipSync } = await import('./fflate.mjs');
  let total = 0,
    count = 0;
  const sizes = new Map();
  const xml = unzipSync(bytes, {
    filter: ({ name, size, originalSize, compression }) => {
      if (++count > 10000) throw new Error('PART_LIMIT');
      if (!parts.has(name)) return false;
      total += originalSize;
      if (
        sizes.has(name) ||
        !Number.isSafeInteger(originalSize) ||
        originalSize <= 0 ||
        size <= 0 ||
        size > bytes.length ||
        (compression === 0 && size !== originalSize) ||
        total > 16 * 1024 * 1024
      )
        throw new Error('XML_LIMIT');
      sizes.set(name, originalSize);
      return true;
    },
  });
  for (const [key, size] of sizes) if (xml[key]?.length !== size) throw new Error('PART_SIZE');
  if (!xml['word/document.xml']) throw new Error('DOCUMENT');
  signal.throwIfAborted();
  const root = readXml(xml['word/document.xml'], 'document');
  const lines = [],
    notes = [],
    anchors = new Map();
  const [body] = elements(root, 'body');
  if (!body) throw new Error('BODY');
  let index = 0;
  for (const p of elements(body, 'p')) {
    if (++index > 40000) throw new Error('LIMIT');
    const where = 'فقرة ' + index;
    const text = paragraph(p);
    if (text) lines.push({ text, where });
    for (const kind of ['footnote', 'endnote']) {
      for (const ref of elements(p, kind + 'Reference').filter(visible)) {
        const id = ref.getAttributeNS(ref.namespaceURI, 'id');
        if (id && /^\d+$/.test(id)) anchors.set(kind + id, where);
      }
    }
  }
  for (const kind of ['footnote', 'endnote']) {
    const part = xml['word/' + kind + 's.xml'];
    if (!part) continue;
    for (const n of elements(readXml(part, kind + 's'), kind)) {
      const key = kind + n.getAttributeNS(n.namespaceURI, 'id');
      const where = anchors.get(key);
      if (!where) continue;
      const text = elements(n, 'p').map(paragraph).join(' ').trim();
      if (text) {
        notes.push({ text, where: 'حاشية • ' + where });
        anchors.delete(key);
      }
    }
  }
  return { lines, notes, unread: anchors.size, format: 'DOCX' };
}

// Reuse the layout pass without storing source text in page summaries.
export function pdfReferenceCollector() {
  const lines = [];
  let unread = 0,
    size = 0;
  function collect(items, i) {
    const start = lines.length;
    let current = '',
      left = Infinity,
      right = -Infinity,
      cell = false,
      paragraph,
      height = 0,
      y = null;
    const flush = () => {
      if (current.trim())
        lines.push({
          text: current.trim(),
          where: 'صفحة ' + i,
          left,
          right,
          page: i,
          y,
          height,
          cell,
          paragraph,
        });
      cell = false;
      paragraph = undefined;
      height = 0;
      y = null;
      current = '';
      left = Infinity;
      right = -Infinity;
    };
    for (const item of items) {
      if (typeof item.str !== 'string') continue;
      size += item.str.length;
      if (size > 2500000 || lines.length > 40000) throw new Error('LIMIT');
      const baseline = item.transform[5];
      if (y !== null && Math.abs(y - baseline) > Math.max(3, item.height * 0.45)) flush();
      if (item.str.trim()) {
        const tag = item.semantics;
        if (paragraph && tag?.paragraph && tag.paragraph !== paragraph) flush();
        cell ||= !!tag?.cell;
        paragraph ??= tag?.paragraph;
        height = Math.max(height, item.height);
        const x = item.transform[4];
        left = Math.min(left, x);
        right = Math.max(right, x + item.width);
      }
      y = baseline;
      current += item.str;
      if (item.hasEOL) flush();
    }
    flush();
    if (lines.length === start) unread++;
  }
  return { collect, data: () => ({ lines, unread, notes: [], format: 'PDF' }) };
}
export async function readPdf(bytes, signal) {
  const { getDocument, GlobalWorkerOptions } = await import('./pdf.min.mjs');
  GlobalWorkerOptions.workerSrc = new globalThis.URL('./pdf.worker.min.mjs', import.meta.url).href;
  const task = getDocument({
    data: bytes,
    isEvalSupported: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
  });
  const stop = () => void task.destroy().catch(() => {});
  signal.addEventListener('abort', stop, { once: true });
  const reader = pdfReferenceCollector();
  try {
    const pdf = await task.promise;
    if (pdf.numPages > 400) throw new Error('PAGES');
    for (let i = 1; i <= pdf.numPages; i++) {
      signal.throwIfAborted();
      const page = await pdf.getPage(i);
      const content = await page.getTextContent({ includeMarkedContent: true });
      const tree = await page.getStructTree().catch(() => null);
      const { raw: items } = structuredText(content.items, tree);
      reader.collect(items, i);
      page.cleanup();
    }
    return reader.data();
  } finally {
    signal.removeEventListener('abort', stop);
    await task.destroy().catch(() => {});
  }
}
export async function inspectReferences(file, format, style, signal) {
  signal.throwIfAborted();
  if (!['DOCX', 'PDF'].includes(format) || file.size > 50 * 1024 * 1024) throw new Error('FORMAT');
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal.throwIfAborted();
  const data = await (format === 'DOCX' ? readWord : readPdf)(bytes, signal);
  signal.throwIfAborted();
  return auditReferences(data, style);
}

// Keep a partial or failed reference reading separate from the layout verdict.
export function pdfAudit(style, profile) {
  let reader = pdfReferenceCollector();
  return {
    collect(items, n) {
      try {
        reader?.collect(items, n);
      } catch {
        reader = null;
      }
    },
    finish() {
      try {
        const data = reader?.data();
        if (!data) throw new Error('LIMIT');
        const a = auditReferences(data, style);
        return {
          ...a,
          profile,
          summary:
            'المراجع المقروءة ' +
            a.entries +
            ' • المرتبطة مبدئيًا ' +
            a.linked +
            ' • التكرارات ' +
            a.findings.length +
            ' • ملاحظات التحقق ' +
            a.review.length,
        };
      } catch {
        return {
          profile,
          unavailable: true,
          summary: 'تعذّرت قراءة المراجع بالكامل. لم يُحسم تحقق نمط التوثيق.',
        };
      } finally {
        reader = null;
      }
    },
  };
}
