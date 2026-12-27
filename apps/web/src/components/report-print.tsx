'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Locale } from '@/i18n/locales';
import { downloadPdf } from '@/lib/check-layout';
import { reportPages } from '@/lib/report-pages';

// Mount only while a report is open. Browser menu / Ctrl+P must use the same
// sheets as the button, even when the host page contains billing or decisions.
const printStyle = `
  .pc-report-paper { display: none !important; }
  @media print {
    @page { size: A4 portrait; margin: 0; }
    html, body {
      display: block !important; margin: 0 !important; padding: 0 !important;
      width: auto !important; height: auto !important; min-height: 0 !important;
      overflow: visible !important; background: white !important;
    }
    body > :not(.pc-report-paper), body::before, body::after { display: none !important; }
    body > .pc-report-paper { display: block !important; }
    .pc-report-paper img {
      display: block; width: 100%; height: 100vh; object-fit: contain;
      break-inside: avoid; print-color-adjust: exact; -webkit-print-color-adjust: exact;
    }
    .pc-report-paper img + img { break-before: page; }
    .pc-report-paper p { margin: 20mm; }
  }
`;

export function ReportPaper({ locale, children }: { locale: Locale; children?: ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div className="pc-report-paper" aria-hidden="true">
      <style>{printStyle}</style>
      {children ?? (
        <p>
          {locale === 'ar'
            ? 'التقرير غير جاهز للطباعة. ارجع إلى التقرير وحاول مجددًا.'
            : 'Report not ready. Return to the report and try again.'}
        </p>
      )}
    </div>,
    document.body,
  );
}

type Output = { make: () => Promise<Blob>; pdf?: Blob; urls?: string[]; failed?: boolean };

export function ReportActions({
  make,
  name,
  locale,
}: {
  make: () => Promise<Blob>;
  name: string;
  locale: Locale;
}) {
  const ar = locale === 'ar';
  const [attempt, setAttempt] = useState(0);
  const [output, setOutput] = useState<Output>();
  const [downloadError, setDownloadError] = useState(false);
  const current = output?.make === make ? output : undefined;
  const pdf = current?.pdf;
  const urls = current?.urls;
  useEffect(() => {
    let active = true;
    const sources: string[] = [];
    setOutput(undefined);
    setDownloadError(false);
    async function prepare() {
      const blob = await make();
      if (!active) return;
      setOutput({ make, pdf: blob });
      const pages = await reportPages(blob);
      if (!active) return;
      for (const page of pages) sources.push(URL.createObjectURL(page));
      // beforeprint cannot await image decoding. Never publish partial pages.
      await Promise.all(
        sources.map((src) => {
          const image = new Image();
          image.src = src;
          return image.decode();
        }),
      );
      if (active) setOutput({ make, pdf: blob, urls: sources });
    }
    void prepare().catch(() => {
      if (active) setOutput((old) => ({ ...old, make, failed: true }));
    });
    return () => {
      active = false;
      sources.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [make, attempt]);

  function download() {
    if (!pdf) return;
    try {
      downloadPdf(pdf, name + '.pdf');
      setDownloadError(false);
    } catch {
      setDownloadError(true);
    }
  }

  return (
    <>
      <ReportPaper locale={locale}>
        {urls?.map((url) => (
          <img key={url} src={url} alt="" />
        ))}
      </ReportPaper>
      <button type="button" disabled={!pdf} onClick={download}>
        {ar ? 'تنزيل التقرير الشامل PDF' : 'Download report PDF'}
      </button>{' '}
      <button type="button" className="secondary" disabled={!urls} onClick={() => window.print()}>
        {ar ? 'طباعة التقرير' : 'Print report'}
      </button>{' '}
      {current?.failed ? (
        <p role="alert">
          {ar ? 'تعذّر تجهيز التقرير للطباعة.' : 'Could not prepare the report for printing.'}{' '}
          <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>
            {ar ? 'إعادة المحاولة' : 'Retry'}
          </button>
        </p>
      ) : !urls ? (
        <span role="status">{ar ? 'جارٍ تجهيز الطباعة…' : 'Preparing print…'}</span>
      ) : null}
      {downloadError && (
        <p role="alert">
          {ar ? 'تعذّر التنزيل. حاول مرة أخرى.' : 'Download failed. Please retry.'}
        </p>
      )}
    </>
  );
}
