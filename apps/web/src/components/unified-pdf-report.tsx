'use client';
import { useState, useEffect } from 'react';
import type { CheckResponse } from '@/lib/api-client';
import type { Locale } from '@/i18n/locales';
import { unifiedReport } from '@/lib/unified-check';
import { SaveCopy } from './check-layout';
import { ReportPaper } from './report-print';
import { ReportTable } from './report-table';

export function UnifiedPdfReport({ check, locale }: { check: CheckResponse; locale: Locale }) {
  const ar = locale === 'ar';
  const [data, setData] = useState<Awaited<ReturnType<typeof unifiedReport>>>();
  const math =
    check.standardVersionLabel === '1.7' &&
    /^IUG\.PDF\.(MASTER|PHD)\.MATH\.FRONT$/.test(check.standardCode);
  const thesis =
    check.standardVersionLabel === '1.7' &&
    /^REF1\.(?:AR|EN)\.(?:APA7|OTHER|CHICAGO18NB)\.PDF\.IUG\.(?:MASTER|PHD)\.[A-Z0-9.]+$/.test(
      check.standardCode,
    );
  const [stage, setStage] = useState<'final' | 'pre-defence'>(math ? 'final' : 'pre-defence');
  const [local, setLocal] = useState<File>();
  const [attempt, retry] = useState(0);
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);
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
      <>
        <ReportPaper locale={locale} />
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
      </>
    );
  if (!data)
    return (
      <>
        <ReportPaper locale={locale} />
        <section className="pc-card" role="status">
          {ar ? 'جارٍ تجهيز التقرير الشامل…' : 'Preparing your report…'}{' '}
          <progress max={1} value={progress} />
        </section>
      </>
    );
  return (
    <ReportTable
      data={data}
      name={'PalCert-Report-' + check.id}
      locale={locale}
      imageOnlyPages={check.pdfDocument?.imageOnlyPages}
      saveCopy={
        <SaveCopy
          make={data.make}
          name={'PalCert-Report-' + check.id}
          locale={locale}
          label={ar ? 'حفظ التقرير في مستنداتي' : 'Save report to Documents'}
        />
      }
    >
      {(math || thesis) && (
        <label>
          {thesis
            ? ar
              ? 'مرحلة الفحص الشخصي. التقديم الرسمي يطبّق شروط التسليم النهائي.'
              : 'Personal check stage. Official submissions use final requirements.'
            : ar
              ? 'مرحلة تسليم الرياضيات في التقرير الشخصي'
              : 'Mathematics submission stage for this personal report'}
          <select
            value={stage}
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
    </ReportTable>
  );
}
