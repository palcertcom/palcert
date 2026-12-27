'use client';
import { useState, useEffect } from 'react';
import type { CheckResponse } from '@/lib/api-client';
import type { Locale } from '@/i18n/locales';
import { unifiedReport } from '@/lib/unified-check';
import { downloadPdf } from '@/lib/check-layout';
import { SaveCopy } from './check-layout';
import styles from './unified-pdf-report.module.css';

export function UnifiedPdfReport({ check, locale }: { check: CheckResponse; locale: Locale }) {
  const ar = locale === 'ar';
  const [data, setData] = useState<Awaited<ReturnType<typeof unifiedReport>>>();
  const math =
    check.standardVersionLabel === '1.7' &&
    /^IUG\.PDF\.(MASTER|PHD)\.MATH\.FRONT$/.test(check.standardCode);
  const [stage, setStage] = useState<'final' | 'pre-defence'>('final');
  const [local, setLocal] = useState<File>();
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const [busy, setBusy] = useState(false);
  const [exportError, setExportError] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    setFailed(false);
    setProgress(0);
    setData(undefined);
    void unifiedReport(
      check,
      locale,
      ctl.signal,
      (p, n) => {
        if (!ctl.signal.aborted) setProgress(p / n);
      },
      local,
      stage,
    )
      .then((value) => {
        if (!ctl.signal.aborted) setData(value);
      })
      .catch(() => {
        if (!ctl.signal.aborted) setFailed(true);
      });
    return () => ctl.abort();
  }, [attempt, check, locale, local, stage]);
  if (failed)
    return (
      <section className="pc-card" role="alert">
        <p>
          {ar
            ? 'تعذّر عرض التقرير كاملًا. تأكد من توفر نسخة PDF الأصلية ثم أعد تحميل التقرير دون شراء فحص جديد.'
            : 'Could not load the full report. Check that the original version is available and retry without a new purchase.'}
        </p>
        <button
          type="button"
          onClick={() => {
            setLocal(undefined);
            retry((n) => n + 1);
          }}
        >
          {ar ? 'إعادة تحميل التقرير دون رسوم' : 'Reload report at no charge'}
        </button>
        <label>
          {ar
            ? 'أو اختر الملف الأصلي من جهازك. نتحقق من تطابقه محليًا دون رفعه.'
            : 'Or select the exact original PDF for local verification without uploading.'}
          <input
            type="file"
            accept="application/pdf,.pdf"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) setLocal(f);
            }}
          />
        </label>
      </section>
    );
  if (!data)
    return (
      <section className="pc-card" role="status">
        {ar ? 'جارٍ تجهيز التقرير الشامل…' : 'Preparing your report…'}{' '}
        <progress max={1} value={progress} />
      </section>
    );
  const { report, make } = data;
  const name = 'PalCert-Report-' + check.id;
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
      {math && (
        <label>
          {ar
            ? 'مرحلة تسليم الرياضيات في التقرير الشخصي'
            : 'Mathematics submission stage for this personal report'}
          <select
            value={stage}
            disabled={busy}
            onChange={(event) => {
              setData(undefined);
              setStage(event.target.value === 'pre-defence' ? 'pre-defence' : 'final');
            }}
          >
            <option value="final">{ar ? 'التسليم النهائي' : 'Final submission'}</option>
            <option value="pre-defence">{ar ? 'قبل المناقشة' : 'Pre-defence'}</option>
          </select>
        </label>
      )}
      <div role="status" className={styles.verdict} data-passed={report.passed}>
        {report.verdict}
      </div>
      {report.source && <p>{report.source}</p>}
      <p>
        <strong>{report.summary}</strong>
      </p>
      <p className="pc-hint">{report.scope}</p>
      {check.pdfDocument?.imageOnlyPages ? (
        <p>
          {ar
            ? 'صفحات مصوّرة. صدّر نسخة PDF تتضمن نصًا قابلًا للبحث'
            : 'Image-only pages. Export a searchable PDF'}{' '}
          ({check.pdfDocument.imageOnlyPages})
        </p>
      ) : null}
      <div className="no-print">
        <button type="button" disabled={busy} onClick={() => void download()}>
          {ar ? 'تنزيل التقرير الشامل PDF' : 'Download report PDF'}
        </button>{' '}
        <SaveCopy
          make={make}
          name={name}
          locale={locale}
          label={ar ? 'حفظ التقرير في مستنداتي' : 'Save report to Documents'}
        />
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
