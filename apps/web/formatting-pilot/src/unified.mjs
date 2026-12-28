import { getDocument, GlobalWorkerOptions } from './pdf.min.mjs';
import { readPages, decide } from './analyze.mjs';
import { pdfAudit } from './reference-reader.mjs';
import { observePage, digitalChecks } from './digital.mjs';
import { pageAudit, referenceTypography } from './edition-audit.mjs';
import { guideChecks, graphicRows } from './guide.mjs';
import { standardProfile, versionKey, referenceCode } from './standard-profile.mjs';
export { checklist } from './checklist.mjs';
export { tablePDF } from './table-pdf.mjs';
GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.min.mjs', import.meta.url).href;

export async function measure(file, code, version, profile, signal, progress, identity) {
  signal.throwIfAborted();
  const target = {
    organizationId: identity?.organizationId,
    standardId: identity?.standardId,
    standardVersionId: identity?.standardVersionId,
    code,
    version,
    pdfPolicy: identity?.pdfPolicy,
  };
  const binding = versionKey(target);
  const selected = standardProfile(target);
  const lang = selected?.language;
  const settings = selected?.settings;
  code = referenceCode(target);
  if (
    !binding ||
    !referenceCode(target) ||
    !code.startsWith('REF1.' + profile?.language + '.' + profile?.style + '.')
  )
    profile = null;
  const audit =
    profile && profile.style !== 'OTHER'
      ? pdfAudit(profile.style, profile.style, !!lang && profile.style === 'CHICAGO18NB')
      : null;
  const guided = lang && !selected.legacy;
  const typography = guided && selected.style === 'APA7' ? referenceTypography(settings) : null;
  const math = selected?.kind === 'math';
  if (!lang && !audit && !math) return { binding };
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
    const pages = await readPages(
      pdf,
      ar,
      canvas,
      progress,
      signal,
      false,
      [],
      audit?.collect,
      lang && !selected.legacy
        ? (items, v, summary, page, raw) =>
            observePage(
              items,
              v,
              summary,
              page,
              raw,
              code,
              graphicRows(canvas, items, v, summary),
              typography,
              settings,
            )
        : lang || math
          ? (items, v, summary, page, raw) =>
              observePage(items, v, summary, page, raw, undefined, undefined, undefined, settings)
          : null,
    );
    signal.throwIfAborted();
    if (lang === 'AR') {
      for (const page of pages) {
        if (page.digital?.arabicDivider) page.separator = true;
      }
    }
    const layout = lang ? decide(pages, ar, selected.settings) : null;
    const { start, end } = layout?.stats || {};
    const references = audit?.finish();
    const markInfo = await pdf.getMarkInfo().catch(() => undefined);
    signal.throwIfAborted();
    return {
      binding,
      layout,
      edition: guided
        ? { ...pageAudit(pages, lang, settings), ...typography?.finish() }
        : undefined,
      guide:
        lang && !selected.legacy ? guideChecks(pages, layout.stats, code, settings) : undefined,
      semanticTags:
        pages.length && pages.every((p) => p.blank || p.structure?.complete)
          ? {
              entry: pages.some((p) => p.structure?.entry),
              citation: pages.some((p) => p.structure?.citation),
            }
          : null,
      tagged: markInfo === undefined ? null : markInfo?.Marked === true,
      references,
      digital:
        lang || math ? digitalChecks(pages, layout?.stats, code, references, settings) : undefined,
      abstracts: pages
        .filter((p) => p.page > 1 && p.page < start && p.abstractLanguage)
        .map((p) => ({
          language: p.abstractLanguage,
          page: p.page,
          words: p.abstractWords,
          contained:
            !!(
              pages[p.page]?.abstractLanguage ||
              pages[p.page]?.sectionBoundary ||
              pages[p.page]?.digital?.epigraph
            ) && (p.abstractLanguage === 'AR' ? p.arabic : p.latin) > 100,
        })),
      sizeWarnings: pages
        .filter(
          (p) =>
            p.page >= start &&
            p.page < end &&
            !p.separator &&
            p.proseSizes.some((n) => Math.abs(n - selected.settings.body) > settings.tolerance),
        )
        .map((p) => p.page),
    };
  } finally {
    signal.removeEventListener('abort', stop);
    canvas.width = canvas.height = 0;
    await task.destroy().catch(() => {});
  }
}
