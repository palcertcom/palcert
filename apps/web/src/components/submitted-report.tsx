'use client';

import { useState, useEffect } from 'react';
import { submittedReport, type Audience, type Revision } from '@/lib/submitted-report';
import type { Locale } from '@/i18n/locales';
import { ReportPaper } from './report-print';
import { ReportTable } from './report-table';

type Props = { revision: Revision; locale: Locale; audience: Audience };

function Preview({ revision, locale, audience }: Props) {
  const ar = locale === 'ar';
  const [data, setData] = useState<Awaited<ReturnType<typeof submittedReport>>>();
  const [failed, setFailed] = useState(false);
  const [progress, setProgress] = useState(0);
  const organizationId = audience.reviewer ? audience.organizationId : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setData(undefined);
    setFailed(false);
    setProgress(0);
    void submittedReport(
      revision,
      organizationId === undefined ? { reviewer: false } : { reviewer: true, organizationId },
      locale,
      signal,
      (page, count) => {
        if (!signal.aborted && count) setProgress(page / count);
      },
    )
      .then((result) => {
        if (!signal.aborted) setData(result);
      })
      .catch(() => {
        if (!signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [revision, organizationId, locale]);
  if (failed)
    return (
      <>
        <ReportPaper locale={locale} />
        <p role="alert">
          {ar
            ? 'تعذّر فتح النسخة المقدّمة والتحقّق منها. أغلق المعاينة وأعد المحاولة.'
            : 'Could not open and verify the submission. Close the preview and try again.'}
        </p>
      </>
    );
  if (!data)
    return (
      <>
        <ReportPaper locale={locale} />
        <p role="status">
          {ar
            ? 'جارٍ التحقق من النسخة وتجهيز التقرير…'
            : 'Verifying the submitted copy and preparing the report…'}{' '}
          <progress max={1} value={progress} />
        </p>
      </>
    );
  return (
    <ReportTable data={data} name={'PalCert-' + revision.id + '-' + locale} locale={locale}>
      <p>
        {ar ? 'بصمة التقرير الفني المحفوظ' : 'Stored technical report digest'}{' '}
        <bdi dir="ltr" style={{ overflowWrap: 'anywhere' }}>
          SHA-256 {revision.reportHash}
        </bdi>
      </p>
    </ReportTable>
  );
}

export function SubmittedReports({
  revisions,
  currentId,
  locale,
  audience,
}: {
  revisions: readonly Revision[];
  currentId: string;
  locale: Locale;
  audience: Audience;
}) {
  const ar = locale === 'ar';
  const [open, setOpen] = useState<string>();
  const ready = revisions.filter(
    (r) =>
      r.documentFormat === 'PDF' &&
      r.evidenceHash &&
      (!('processingStatus' in r) || r.processingStatus === 'READY'),
  );
  if (!ready.length) return null;
  return (
    <section className="pc-card">
      <h2 className="pc-card-title">{ar ? 'تقارير الفحص المقدّمة' : 'Submitted check reports'}</h2>
      <p className="pc-hint">
        {ar
          ? 'يُعرض الجدول من المستند والتقرير المحفوظين لكل إصدار بعد التحقق من بصمتيهما. لا تغيّر المعاينة النتيجة الرسمية أو قرار المؤسسة.'
          : 'Each table uses the verified document and report for that revision. Viewing it does not change the recorded result or institutional decision.'}
      </p>
      {ready.map((r) => {
        const active = open === r.id;
        return (
          <div key={r.id}>
            <p>
              <button
                type="button"
                className="secondary"
                aria-expanded={active}
                onClick={() => setOpen(active ? undefined : r.id)}
              >
                {active
                  ? ar
                    ? 'إغلاق المعاينة'
                    : 'Close preview'
                  : ar
                    ? 'معاينة تقرير الفحص PDF'
                    : 'Preview check report PDF'}
                {' • '}
                {ar ? 'الإصدار ' : 'Revision '}
                {r.revisionNumber}
                {r.id === currentId
                  ? ar
                    ? ' (الحالي)'
                    : ' (current)'
                  : ar
                    ? ' (سابق)'
                    : ' (previous)'}
              </button>{' '}
              <bdi>{r.submittedAt?.slice(0, 10)}</bdi>
            </p>
            {active && (
              <Preview
                revision={r}
                audience={audience}
                locale={locale}
                key={[
                  r.id,
                  r.reportHash,
                  locale,
                  audience.reviewer ? audience.organizationId : 'owner',
                ].join('/')}
              />
            )}
          </div>
        );
      })}
    </section>
  );
}
