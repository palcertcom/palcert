'use client';
import { useEffect, useRef, useState } from 'react';
import { checkCode } from '@/lib/standard-profile';
import { profileLabel, referenceProfile } from '@palcert/contracts/standards/reference-profile';
import type { Locale } from '@/i18n/locales';
import type { CheckResponse } from '@/lib/api-client';
import { checkReferences, reportPdf, downloadPdf, type ReferenceAudit } from '@/lib/check-layout';

export function ReferenceReview({
  check,
  locale,
  stage,
}: {
  check: CheckResponse;
  locale: Locale;
  stage?: 'before' | 'after';
}) {
  const ar = locale === 'ar';
  const profile = referenceProfile(checkCode(check));
  const [audit, setAudit] = useState<ReferenceAudit | null>(null);
  const [state, setState] = useState<'idle' | 'reading' | 'failed' | 'exporting' | 'exportFailed'>(
    'idle',
  );
  const running = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      running.current?.abort();
    },
    [],
  );
  if (
    !profile ||
    profile.style === 'OTHER' ||
    check.status !== 'COMPLETED' ||
    !check.documentFormat
  )
    return null;
  const bibliographyOnly = profile.style.startsWith('APA');
  const stageLabel = stage === 'before' ? ' قبل التصحيح' : stage === 'after' ? ' بعد التصحيح' : '';
  const name = profileLabel(checkCode(check), locale);
  const busy = state === 'reading' || state === 'exporting';
  const inputFormat = check.documentFormat === 'PDF' ? '.pdf' : '.docx';
  async function execute(exporting: boolean, local?: File) {
    if (running.current) return;
    const task = new AbortController();
    running.current = task;
    setState(exporting ? 'exporting' : 'reading');
    try {
      if (exporting && audit) {
        const pdf = await reportPdf(check, 'تقرير المعيار' + stageLabel, audit);
        if (!task.signal.aborted) downloadPdf(pdf, 'PalCert-References-' + check.id + '.pdf');
      } else {
        const result = await checkReferences(check, task.signal, local);
        if (!task.signal.aborted) setAudit(result);
      }
      if (!task.signal.aborted) setState('idle');
    } catch {
      if (!task.signal.aborted) setState(exporting ? 'exportFailed' : 'failed');
    } finally {
      if (running.current === task) running.current = null;
    }
  }
  function reset() {
    running.current?.abort();
    running.current = null;
    setAudit(null);
    setState('idle');
  }
  return (
    <section
      className="pc-card"
      aria-label={ar ? 'فحص المراجع' + stageLabel : 'Reference review ' + (stage ?? '')}
    >
      <h3 className="pc-card-title">
        {ar ? 'تدقيق المراجع' + stageLabel : 'Reference review ' + (stage ?? '')} ·{' '}
        <bdi>{name}</bdi>
      </h3>
      <p className="pc-hint">
        {ar
          ? (bibliographyOnly
              ? 'يفحص المتصفح تنسيق قائمة المراجع'
              : 'يفحص المتصفح الاستشهادات وقائمة المراجع') +
            ' في النسخة المحددة دون إرسالها إلى خدمة خارجية. النتائج إرشادية ولا تغيّر قرار المؤسسة أو الملف أو الرصيد.'
          : 'Checks the selected version in this browser. Results are in Arabic and do not affect your document, balance or institutional result.'}
      </p>
      {!audit && !busy && (
        <button type="button" onClick={() => void execute(false)}>
          {bibliographyOnly
            ? ar
              ? 'تدقيق قائمة المراجع'
              : 'Review bibliography'
            : ar
              ? 'تدقيق الاستشهادات والمراجع'
              : 'Review citations and references'}
        </button>
      )}
      {busy && (
        <p role="status">
          {state === 'exporting'
            ? ar
              ? 'جارٍ إعداد التقرير…'
              : 'Preparing report…'
            : ar
              ? 'جارٍ تدقيق المراجع…'
              : 'Checking references…'}
        </p>
      )}
      {state === 'failed' && (
        <>
          <p role="alert">
            {ar
              ? 'تعذّر التحقق من النسخة أو قراءتها. يمكنك اختيار الملف المطابق من جهازك. لم تصدر نتيجة.'
              : 'Could not verify or read the version. Choose the identical file on this device. No result was produced.'}
          </p>
          <input
            type="file"
            accept={inputFormat}
            aria-label={ar ? 'اختيار الملف المطابق للمراجع' : 'Identical source for references'}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void execute(false, file);
            }}
          />
        </>
      )}
      {audit && (
        <div dir="rtl" lang="ar">
          <p role="status">
            المراجع المقروءة {audit.entries}
            {!bibliographyOnly && (
              <>
                {' '}
                • المراجع المرتبطة مبدئيًا {audit.linked} • الاستشهادات أو الحواشي المقروءة{' '}
                {audit.checked} • الروابط المحتملة {audit.matches}
              </>
            )}
          </p>
          <p>
            المخالفات {audit.findings.length} • ملاحظات التحقق {audit.review.length}
          </p>
          <p className="pc-hint">
            تعتمد المطابقة على النص المقروء. لا تثبت صحة المصادر أو المطابقة الكاملة للدليل. قد لا
            تظهر الأرقام التلقائية والحواشي المصوّرة.
          </p>
          {(
            [
              ['التكرارات', audit.findings],
              ['ملاحظات تحتاج إلى تحقق', audit.review],
              ['تفاصيل الربط بالمراجع', bibliographyOnly ? [] : (audit.details ?? [])],
            ] as const
          ).map(
            ([title, rows]) =>
              rows.length > 0 && (
                <details key={title} open={rows.length <= 8}>
                  <summary>
                    {title} ({rows.length})
                  </summary>
                  <ol>
                    {rows.map((row, index) => (
                      <li key={index}>
                        <strong>{row.title}</strong> · {row.location} — {row.fix}
                      </li>
                    ))}
                  </ol>
                </details>
              ),
          )}
          <button type="button" disabled={busy} onClick={() => void execute(true)}>
            تنزيل تقرير المعيار والمراجع PDF
          </button>
          {state === 'exportFailed' && (
            <p role="alert">تعذّر إعداد التقرير الكامل. تبقى النتائج معروضة هنا.</p>
          )}
        </div>
      )}
      {(busy || audit) && (
        <button type="button" className="secondary" onClick={reset}>
          {ar ? 'إغلاق تدقيق المراجع' : 'Close reference review'}
        </button>
      )}
    </section>
  );
}
