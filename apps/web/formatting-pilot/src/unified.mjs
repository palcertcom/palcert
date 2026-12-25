import { getDocument, GlobalWorkerOptions } from './pdf.min.mjs';
import { readPages, decide } from './analyze.mjs';
import { pdfAudit } from './reference-reader.mjs';
import { guideLanguage } from './checklist.mjs';
export { checklist } from './checklist.mjs';
export { tablePDF } from './table-pdf.mjs';
GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', import.meta.url).href;

export async function measure(file, code, version, profile, signal, progress) {
  signal.throwIfAborted();
  const lang = guideLanguage(code, version);
  const audit =
    profile && profile.style !== 'OTHER' ? pdfAudit(profile.style, profile.style) : null;
  if (!lang && !audit) return {};
  const canvas = globalThis.document.createElement('canvas');
  const task = getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    verbosity: 0,
    isEvalSupported: false,
    useWasm: false,
    disableFontFace: true,
    useSystemFonts: true,
    stopAtErrors: true,
    enableXfa: false,
  });
  task.onPassword = () => {
    void task.destroy().catch(() => {});
  };
  const stop = () => {
    void task.destroy().catch(() => {});
  };
  signal.addEventListener('abort', stop, { once: true });
  try {
    signal.throwIfAborted();
    const pdf = await task.promise;
    const ar = (lang || profile?.language) === 'AR';
    const pages = await readPages(pdf, ar, canvas, progress, signal, false, [], audit?.collect);
    signal.throwIfAborted();
    const layout = lang ? decide(pages, ar) : null;
    const { start, end } = layout?.stats || {};
    return {
      layout,
      references: audit?.finish(),
      abstracts: pages
        .filter((p) => p.page > 1 && p.page < start && p.abstractLanguage)
        .map((p) => ({
          language: p.abstractLanguage,
          page: p.page,
          words: p.abstractWords,
          contained:
            !!(pages[p.page]?.abstractLanguage || pages[p.page]?.sectionBoundary) &&
            (p.abstractLanguage === 'AR' ? p.arabic : p.latin) > 100,
        })),
      sizeWarnings: pages
        .filter(
          (p) =>
            p.page >= start &&
            p.page < end &&
            !p.separator &&
            p.proseSizes.some((n) => Math.abs(n - (ar ? 14 : 12)) > 0.3),
        )
        .map((p) => p.page),
    };
  } finally {
    signal.removeEventListener('abort', stop);
    canvas.width = canvas.height = 0;
    await task.destroy().catch(() => {});
  }
}
