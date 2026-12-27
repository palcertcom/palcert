'use client';
import { useState, type ReactNode } from 'react';
import type { Locale } from '@/i18n/locales';
import type { Checklist } from '@/lib/unified-check';
import { downloadPdf } from '@/lib/check-layout';
import styles from './unified-pdf-report.module.css';

export function ReportTable({
  data,
  name,
  locale,
  children,
  imageOnlyPages,
  saveCopy,
}: {
  data: { report: Checklist; make: () => Promise<Blob> };
  name: string;
  locale: Locale;
  children?: ReactNode;
  imageOnlyPages?: number | null;
  saveCopy?: ReactNode;
}) {
  const ar = locale === 'ar';
  const { report, make } = data;
  const [exportError, setExportError] = useState(false);
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    setExportError(false);
    try {
      downloadPdf(await make(), name + '.pdf');
    } catch {
      setExportError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="pc-card" aria-label={report.title}>
      <h2>{report.title}</h2>
      {children}
      <div role="status" className={styles.verdict} data-passed={report.passed}>
        {report.verdict}
      </div>
      {report.source && <p>{report.source}</p>}
      <p>
        <strong>{report.summary}</strong>
      </p>
      <p className="pc-hint">{report.scope}</p>
      {imageOnlyPages ? (
        <p>
          {ar
            ? 'صفحات مصوّرة. صدّر نسخة PDF تتضمن نصًا قابلًا للبحث'
            : 'Image-only pages. Export a searchable PDF'}{' '}
          ({imageOnlyPages})
        </p>
      ) : null}
      <div className="no-print">
        <button type="button" disabled={busy} onClick={() => void download()}>
          {ar ? 'تنزيل التقرير الشامل PDF' : 'Download report PDF'}
        </button>{' '}
        {saveCopy}
        {exportError && (
          <p role="alert">
            {ar
              ? 'تعذر التنزيل. يمكنك طباعة الجدول.'
              : 'Download failed. You can print this table.'}
          </p>
        )}
      </div>
      <div className={styles.viewport}>
        <table className={styles.table}>
          <thead>
            <tr>
              {report.columns.map((title) => (
                <th scope="col" key={title}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {report.items.map((row) => (
              <tr key={row.id} data-status={row.state} data-empty={row.note ? undefined : true}>
                <td>{row.serial}</td>
                <th scope="row">
                  <bdi>{row.title}</bdi>
                </th>
                <td>{row.state === 'pass' ? '✓' : ''}</td>
                <td>{row.state === 'fail' ? '✓' : ''}</td>
                <td data-label={report.columns[4]}>
                  <bdi>{row.note}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
