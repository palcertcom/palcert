'use client';

import { checkCode, checkProfile } from '@/lib/standard-profile';
import { referenceProfile, profileLabel } from '@palcert/contracts/standards/reference-profile';
import Link from 'next/link';
import { ReferenceReview } from './reference-review';
import { useEffect, useRef, useState } from 'react';
import type { Locale } from '@/i18n/locales';
import type { CheckResponse } from '@/lib/api-client';
import { accountReport, downloadPdf, pdfSource, reportPdf, storePdf } from '@/lib/check-layout';

type Saved = { report: () => Promise<Blob>; dispose: () => void };

export function SaveCopy({
  make,
  name,
  locale,
  label,
}: {
  make: () => Promise<Blob>;
  name: string;
  locale: Locale;
  label: string;
}) {
  const ar = locale === 'ar';
  const [busy, setBusy] = useState(false);
  const [id, setId] = useState('');
  const [failed, setFailed] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function save() {
    if (controller.current || id) return;
    const ctl = new AbortController();
    controller.current = ctl;
    setFailed(false);
    setBusy(true);
    try {
      const doc = await storePdf(await make(), name, ctl.signal);
      if (!ctl.signal.aborted) setId(doc);
    } catch {
      if (!ctl.signal.aborted) setFailed(true);
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }
  return id ? (
    <Link href={'/' + locale + '/documents/' + id}>
      {ar ? 'متابعة حالة المستند المرفوع' : 'View uploaded document status'}
    </Link>
  ) : (
    <>
      <button type="button" className="secondary" disabled={busy} onClick={() => void save()}>
        {busy ? (ar ? 'جارٍ الحفظ…' : 'Saving…') : label}
      </button>
      {failed && (
        <p role="alert">
          {ar
            ? 'تعذّر تأكيد الحفظ. راجع المستندات قبل المحاولة مجددًا.'
            : 'Could not confirm the save. Check Documents before retrying.'}
        </p>
      )}
    </>
  );
}

export function ReportDownload({
  check,
  locale,
  stage,
}: {
  check: CheckResponse;
  locale: Locale;
  stage?: 'before' | 'after';
}) {
  const ar = locale === 'ar';
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!check.reportId || check.status !== 'COMPLETED' || !check.counts || !check.documentFormat)
    return null;
  const title =
    stage === 'before'
      ? 'تقرير ما قبل التصحيح'
      : stage === 'after'
        ? 'تقرير إعادة الفحص بعد التصحيح'
        : 'تقرير فحص المعيار';
  const make = () => reportPdf(check, title);
  const name = 'PalCert-' + (stage ?? 'Report') + '-' + check.id;
  async function download() {
    setFailed(false);
    setBusy(true);
    try {
      downloadPdf(await make(), name + '.pdf');
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="no-print">
      <div className="pc-actions">
        <button type="button" disabled={busy} onClick={() => void download()}>
          {busy
            ? ar
              ? 'جارٍ إعداد التقرير…'
              : 'Preparing report…'
            : ar
              ? 'تنزيل ' + title + ' PDF'
              : stage
                ? 'Download ' + stage + ' report (Arabic PDF)'
                : 'Download standard report (Arabic PDF)'}
        </button>
        {!stage && (
          <SaveCopy
            make={make}
            name={name}
            locale={locale}
            label={ar ? 'حفظ التقرير في مستنداتي' : 'Save report in Documents'}
          />
        )}
      </div>
      <ReferenceReview
        key={[check.id, check.documentVersionId, check.standardCode, check.reportId].join('/')}
        check={check}
        locale={locale}
        stage={stage}
      />
      {failed && (
        <p role="alert">
          {ar
            ? 'تعذّر إعداد التقرير الكامل. أعد المحاولة أو استخدم الطباعة.'
            : 'Could not prepare a complete report. Retry or use Print.'}
        </p>
      )}
    </div>
  );
}

export function PdfLayout(props: Parameters<typeof InstitutionLayout>[0]) {
  if (props.check && checkProfile(props.check)?.kind !== 'thesis') return null;
  return <InstitutionLayout {...props} />;
}
function InstitutionLayout({
  documentId,
  versionId,
  name,
  locale,
  selectedCode,
  check,
}: {
  documentId: string;
  versionId: string;
  name: string;
  locale: Locale;
  selectedCode?: string;
  check?: CheckResponse;
}) {
  const ar = locale === 'ar';
  const host = useRef<HTMLDivElement>(null);
  const running = useRef<AbortController | null>(null);
  const view = useRef<Saved | null>(null);
  const [state, setState] = useState<'closed' | 'fetching' | 'reading' | 'ready' | 'error'>(
    'closed',
  );
  const code = check ? checkCode(check) : (selectedCode ?? '');
  const required = referenceProfile(code);
  const [lang, setLang] = useState(required?.language.toLowerCase() ?? 'auto');
  const [side, setSide] = useState('before');
  const [copy, setCopy] = useState<Blob | null>(null);
  const release = () => {
    running.current?.abort();
    running.current = null;
    view.current?.dispose();
    view.current = null;
    host.current?.shadowRoot?.replaceChildren();
  };
  useEffect(() => () => release(), []);
  function close() {
    release();
    setState('closed');
    setCopy(null);
    setSide('before');
  }
  async function open(file?: File) {
    if (state !== 'closed' && state !== 'error') return;
    release();
    const ctl = new AbortController();
    running.current = ctl;
    setState('fetching');
    try {
      if (
        check &&
        (check.documentId !== documentId ||
          check.documentVersionId !== versionId ||
          check.documentFormat !== 'PDF' ||
          check.status !== 'COMPLETED')
      )
        throw new Error('CHECK');
      const modulePath = '/check-layout/app.mjs';
      const templatePath = '/check-layout/panel.mjs';
      const [source, { mount }, { panel }] = await Promise.all([
        pdfSource(documentId, versionId, ctl.signal, file),
        import(/* webpackIgnore: true */ modulePath),
        import(/* webpackIgnore: true */ templatePath),
      ]);
      if (ctl.signal.aborted || !host.current) return;
      const root = host.current.shadowRoot ?? host.current.attachShadow({ mode: 'open' });
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = '/check-layout/style.css';
      // This module is a build-time constant. User strings never enter the template.
      const template = document.createElement('template');
      template.innerHTML = panel;
      root.replaceChildren(style, template.content);
      root.getElementById('entry')?.setAttribute('hidden', '');
      root.getElementById('reset')?.setAttribute('hidden', '');
      setState('reading');
      view.current = mount(root, {
        ...source,
        name,
        lang,
        style: required?.style,
        profile: profileLabel(code, 'ar'),
        close,
        account: check ? () => accountReport(check) : undefined,
        onFailure: () => {
          if (!ctl.signal.aborted) setState('error');
        },
        onResult: (next: string, blob?: Blob) => {
          if (ctl.signal.aborted) return;
          setCopy(blob ?? null);
          setSide(next);
          setState('ready');
        },
      });
    } catch {
      if (!ctl.signal.aborted) setState('error');
    }
  }
  return (
    <section className="pc-card no-print" aria-label={ar ? 'تنسيق PDF' : 'PDF layout'}>
      <h2 className="pc-card-title">
        {ar
          ? 'فحص تنسيق PDF • الجامعة الإسلامية بغزة'
          : 'PDF layout check · Islamic University of Gaza'}
      </h2>
      <p>
        <bdi>{name}</bdi>
      </p>
      <p className="pc-hint">
        {ar
          ? 'يفحص المتصفح نسخة المستند المحددة محليًا دون رسوم إضافية. لا يغيّر نتيجة معيار المؤسسة. يمكن تحريك محتوى الصفحة والتذييل معًا عند التحقق من سلامة النسخة. تُحفظ النسخ في حسابك فقط عند اختيار الحفظ.'
          : 'Local layout review of this version uses the IUG profile and has Arabic controls. It does not charge or change a standard check. Only verified whole-page adjustments are available. Save explicitly to add a separate document.'}
      </p>
      {(state === 'closed' || state === 'error') && (
        <div className="pc-actions">
          <label>
            {ar ? 'لغة الرسالة' : 'Thesis language'}{' '}
            <select disabled={!!required} value={lang} onChange={(e) => setLang(e.target.value)}>
              <option value="auto">{ar ? 'تلقائي' : 'Auto'}</option>
              <option value="ar">العربية</option>
              <option value="en">English</option>
            </select>
          </label>
          <button type="button" onClick={() => void open()}>
            {ar ? 'فحص تنسيق هذه النسخة' : 'Inspect this PDF'}
          </button>
        </div>
      )}
      {state === 'error' && (
        <>
          <p role="alert">
            {ar
              ? 'تعذّر فحص هذه النسخة. يمكنك اختيار الملف نفسه من جهازك للتحقق من مطابقته. الحد 50 ميغابايت و400 صفحة.'
              : 'Could not inspect this version. Choose the identical file for verification. Limit 50 MiB and 400 pages.'}
          </p>
          <input
            aria-label={ar ? 'الملف المطابق' : 'Identical file'}
            type="file"
            accept="application/pdf,.pdf"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void open(file);
              e.target.value = '';
            }}
          />
        </>
      )}
      {state === 'fetching' && (
        <p role="status">
          {ar ? 'جارٍ التحقق من نسخة الملف…' : 'Verifying this document version…'}
        </p>
      )}
      {state !== 'closed' && (
        <button type="button" className="secondary" onClick={close}>
          {ar ? 'إغلاق فحص التنسيق' : 'Close layout review'}
        </button>
      )}
      {required && (
        <p>
          {profileLabel(code, locale)} ·{' '}
          {required.style === 'OTHER'
            ? ar
              ? 'لا يتوفر تدقيق آلي للدليل الخاص.'
              : 'Custom guide checks are unavailable.'
            : ar
              ? 'يشمل الفحص المحلي تدقيقًا جزئيًا للمراجع.'
              : 'Local review includes a partial citation check.'}
        </p>
      )}
      <div ref={host} lang="ar" dir="rtl" />
      {state === 'ready' && (
        <div className="pc-actions">
          <SaveCopy
            key={side}
            name={'PalCert-Layout-' + side + '-' + versionId}
            locale={locale}
            make={() => view.current!.report()}
            label={ar ? 'حفظ التقرير المعروض في مستنداتي' : 'Save displayed report in Documents'}
          />
          {copy && (
            <SaveCopy
              name={'PalCert-Corrected-' + versionId}
              locale={locale}
              make={() => Promise.resolve(copy)}
              label={
                ar ? 'حفظ النسخة المصححة كمستند جديد' : 'Save corrected copy as a new document'
              }
            />
          )}
        </div>
      )}
    </section>
  );
}
