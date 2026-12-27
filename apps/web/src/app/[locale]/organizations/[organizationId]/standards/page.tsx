'use client';

import { ProfileFields, profileCode, pdfPresets } from '@/components/reference-profile';
import {
  profileLabel,
  organizationReferenceCode,
  type ReferenceProfile,
} from '@palcert/contracts/standards/reference-profile';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { StandardImportWizard } from '@/components/standard-transfer';
import { AcademicStandards } from '@/components/academic-standards';
import { DeleteEmptyDefinition } from '@/components/standards-manage';
import { FormError, FormSuccess } from '@/components/auth-form';
import { DataTable, type DataColumn } from '@/components/ui/data-table';
import { PageHeader } from '@/components/ui/page-header';
import { EmptyState } from '@/components/ui/states';
import { StatusBadge } from '@/components/ui/status-badge';
import { OrganizationShell, type OrganizationShellState } from '@/components/organization-shell';
import { getAuthMessages } from '@/i18n/auth-messages';
import { getStandardsMessages } from '@/i18n/standards-messages';
import { getStandardTransferMessages } from '@/i18n/standard-transfer-messages';
import {
  ApiError,
  standardsApi,
  type DocumentTypeResponse,
  type StandardResponse,
} from '@/lib/api-client';

function StandardsSection({ organizationId, permissions, locale }: OrganizationShellState) {
  const messages = getStandardsMessages(locale);
  const auth = getAuthMessages(locale);

  const [standards, setStandards] = useState<StandardResponse[]>([]);
  const [documentTypes, setDocumentTypes] = useState<DocumentTypeResponse[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [createdId, setCreatedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [creating, setCreating] = useState(false);
  const [profile, setProfile] = useState<ReferenceProfile | null>(null);
  const [code, setCode] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [nameAr, setNameAr] = useState('');
  const [documentTypeId, setDocumentTypeId] = useState('');

  const [presetCode, setPresetCode] = useState('');
  const preset = pdfPresets.find((item) => item.code === presetCode);
  const typedCode = code.trim().toUpperCase();
  const prefixed = typedCode.startsWith('REF1.') || typedCode.startsWith('ACAD1.');
  const finalCode =
    preset && !prefixed
      ? preset.code + '.' + typedCode
      : profileCode(code, preset ? null : profile);
  const codeMismatch = !!preset && prefixed && !typedCode.startsWith(preset.code + '.');
  const duplicatePrefix = /\.REF1\./.test(finalCode) && finalCode.startsWith('REF1.');
  const validType = documentTypes.some((type) => type.id === documentTypeId);
  const invalid =
    !validType ||
    codeMismatch ||
    duplicatePrefix ||
    finalCode.length > 64 ||
    [code, nameAr, nameEn].some((value) => value.trim().length < 2);
  const canCreate = permissions.has('standard:definition:create');
  const canImport =
    permissions.has('standard:version:create') && permissions.has('standard:rule:write');
  const transfer = getStandardTransferMessages(locale);

  const describe = useCallback(
    (caught: unknown): string =>
      caught instanceof ApiError
        ? (messages.errors[caught.code] ?? caught.message ?? auth.genericError)
        : auth.genericError,
    [auth, messages],
  );

  const load = useCallback(
    async (cursor?: string): Promise<void> => {
      try {
        const page = await standardsApi.standards(organizationId, {
          ...(cursor === undefined ? {} : { cursor }),
          ...(search === '' ? {} : { search }),
        });
        setStandards((current) =>
          cursor === undefined ? page.items : [...current, ...page.items],
        );
        setNextCursor(page.nextCursor);
      } catch (caught) {
        setError(describe(caught));
      }
    },
    [describe, organizationId, search],
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!canCreate) return;
    void standardsApi
      .documentTypes(organizationId)
      .then((page) => {
        const active = page.items.filter((item) => item.status === 'ACTIVE');
        setDocumentTypes(active);
        setDocumentTypeId(active.length === 1 ? active[0]!.id : '');
      })
      .catch(() => undefined);
  }, [canCreate, organizationId]);

  async function create(): Promise<void> {
    setError(null);
    if (saving || invalid) return;
    setSaving(true);
    setNotice(null);
    setCreatedId(null);
    try {
      const created = await standardsApi.createStandard(organizationId, {
        documentTypeId,
        code: finalCode,
        nameEn: nameEn.trim(),
        nameAr: nameAr.trim(),
      });
      setCreatedId(created.id);
      setNotice(messages.saved);
      setCreating(false);
      setCode('');
      setProfile(null);
      setPresetCode('');
      if (documentTypes.length !== 1) setDocumentTypeId('');
      setNameEn('');
      setNameAr('');
      await load();
    } catch (caught) {
      setError(describe(caught));
    } finally {
      setSaving(false);
    }
  }

  const base = `/${locale}/organizations/${organizationId}/standards`;
  const columns: DataColumn<(typeof standards)[number]>[] = [
    {
      key: 'name',
      header: locale === 'ar' ? 'اسم المعيار' : 'Standard name',
      primary: true,
      preview: (row) =>
        [
          row.nameAr,
          row.nameEn,
          profileLabel(organizationReferenceCode(row.code, organizationId), locale),
        ]
          .filter(Boolean)
          .join(' · '),
      cell: (standard) => (
        <span className="pc-cell-stack">
          <Link href={`${base}/${standard.id}`} dir="auto">
            {locale === 'ar' ? standard.nameAr || standard.nameEn : standard.nameEn}
          </Link>
          <small>
            {profileLabel(organizationReferenceCode(standard.code, organizationId), locale)}
          </small>
          {standard.nameAr && (
            <span className="pc-hint" dir="auto" lang={locale === 'ar' ? 'en' : 'ar'}>
              {locale === 'ar' ? standard.nameEn : standard.nameAr}
            </span>
          )}
        </span>
      ),
    },
    {
      key: 'code',
      header: messages.standardCode,
      preview: (row) => row.code,
      cell: (standard) => (
        <Link href={`${base}/${standard.id}`}>
          <code dir="ltr">{standard.code}</code>
        </Link>
      ),
    },
    {
      key: 'type',
      header: messages.documentType,
      cell: (standard) => <bdi>{standard.documentTypeName}</bdi>,
    },
    {
      key: 'versions',
      summary: true,
      header: messages.versions,
      align: 'end',
      cell: (standard) => standard.versionCount,
    },
    {
      key: 'inForce',
      header: messages.inForce,
      cell: (standard) =>
        standard.publishedVersionLabel === null ? (
          <StatusBadge tone="neutral" label={messages.notPublished} />
        ) : (
          <StatusBadge tone="success" label={standard.publishedVersionLabel} />
        ),
    },
  ];

  if (permissions.has('standard:definition:archive')) {
    columns.push({
      key: 'delete',
      header: locale === 'ar' ? 'الحذف' : 'Deletion',
      cell: (standard) => (
        <DeleteEmptyDefinition
          key={standard.updatedAt}
          locale={locale}
          organizationId={organizationId}
          target={standard}
          onDeleted={async (message) => {
            setError(null);
            setNotice(message);
            setCreatedId((current) => (current === standard.id ? null : current));
            setStandards((current) => current.filter((item) => item.id !== standard.id));
            await load();
          }}
        />
      ),
    });
  }

  return (
    <>
      <PageHeader
        title={messages.standardsTitle}
        description={messages.standardsSubtitle}
        actions={
          canCreate && !creating ? (
            <>
              <button type="button" onClick={() => setCreating(true)}>
                + {messages.newStandard}
              </button>
              {canImport && (
                <Link
                  className="pc-btn pc-btn-secondary"
                  href={`/${locale}/organizations/${organizationId}/standards/import`}
                >
                  {transfer.importStandard}
                </Link>
              )}
            </>
          ) : canImport && !creating ? (
            <Link
              className="pc-btn pc-btn-secondary"
              href={`/${locale}/organizations/${organizationId}/standards/import`}
            >
              {transfer.importStandard}
            </Link>
          ) : undefined
        }
      />

      {error !== null && <FormError message={error} />}
      {notice !== null && <FormSuccess message={notice} />}

      {createdId && canImport && (
        <p>
          <Link href={base + '/' + createdId}>{transfer.openCreated}</Link>
        </p>
      )}
      {canCreate && canImport && !creating && permissions.has('standard:definition:read') && (
        <StandardImportWizard
          organizationId={organizationId}
          locale={locale}
          canCreateStandard
          template="word"
        />
      )}
      {canCreate && !creating && (
        <AcademicStandards
          key={organizationId}
          locale={locale}
          organizationId={organizationId}
          types={documentTypes}
          canDerive={canImport}
          onCreated={() => void load()}
        />
      )}

      {canCreate && creating && (
        <section className="pc-card pc-form-card" aria-labelledby="new-standard-heading">
          <h2 id="new-standard-heading" className="pc-card-title">
            {messages.newStandard}
          </h2>
          <form
            className="pc-form"
            onSubmit={(event) => {
              event.preventDefault();
              void create();
            }}
          >
            <div className="pc-field">
              <label htmlFor="documentTypeId">{messages.documentType}</label>
              <select
                id="documentTypeId"
                value={documentTypeId}
                onChange={(event) => setDocumentTypeId(event.target.value)}
                required
              >
                <option value="" disabled>
                  {locale === 'ar' ? 'اختر نوع المستند' : 'Select a document type'}
                </option>
                {documentTypes.map((type) => (
                  <option key={type.id} value={type.id}>
                    {type.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="pc-field">
              <label htmlFor="pdf-preset">
                {locale === 'ar' ? 'قالب معيار PDF' : 'PDF standard template'}
              </label>
              <select
                id="pdf-preset"
                value={presetCode}
                onChange={(e) => {
                  const value = e.target.value;
                  const next = pdfPresets.find((item) => item.code === value);
                  setPresetCode(value);
                  if (!nameEn.trim() || nameEn === preset?.nameEn) setNameEn(next?.nameEn ?? '');
                  if (!nameAr.trim() || nameAr === preset?.nameAr) setNameAr(next?.nameAr ?? '');
                }}
              >
                <option value="">{locale === 'ar' ? 'إعداد يدوي' : 'Manual setup'}</option>
                {pdfPresets.map((item) => (
                  <option key={item.code} value={item.code}>
                    {locale === 'ar' ? item.nameAr : item.nameEn}
                  </option>
                ))}
              </select>
              {preset && (
                <p className="pc-hint">
                  {locale === 'ar'
                    ? 'اكتب رمزًا للتخصص أو الدرجة. أضف إصدارًا وقواعده ثم انشره لإتاحته للطلاب.'
                    : 'Enter a program or degree code. Add a version and its rules, then publish to make it selectable.'}{' '}
                  <bdi>{finalCode}</bdi>
                </p>
              )}
              <label htmlFor="standardCode">{messages.standardCode}</label>
              <input
                id="standardCode"
                className="pc-input-ltr"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                required
                minLength={2}
              />
              <p className="pc-hint">{messages.standardCodeHint}</p>
              {codeMismatch && (
                <p role="alert">
                  {locale === 'ar'
                    ? 'الرمز لا يطابق القالب. اختر القالب المناسب أو الإعداد اليدوي.'
                    : 'Code and template do not match. Select the matching template or manual setup.'}
                </p>
              )}
              {duplicatePrefix && (
                <p role="alert">
                  {locale === 'ar'
                    ? 'تكررت بادئة الرمز. أدخل الرمز الكامل مرة واحدة.'
                    : 'Repeated prefix. Enter the full code only once.'}
                </p>
              )}
            </div>
            <div className="pc-field">
              {!preset && (
                <ProfileFields
                  organizationId={organizationId}
                  code={code}
                  profile={profile}
                  change={setProfile}
                  locale={locale}
                />
              )}
              <label htmlFor="standardNameEn">{messages.nameEn}</label>
              <input
                id="standardNameEn"
                dir="ltr"
                lang="en"
                value={nameEn}
                onChange={(event) => setNameEn(event.target.value)}
                required
                minLength={2}
              />
            </div>
            <div className="pc-field">
              <label htmlFor="standardNameAr">{messages.nameAr}</label>
              <input
                id="standardNameAr"
                dir="rtl"
                lang="ar"
                value={nameAr}
                onChange={(event) => setNameAr(event.target.value)}
                required
                minLength={2}
              />
            </div>
            <div className="pc-actions">
              <button type="submit" disabled={saving || invalid}>
                {messages.create}
              </button>
              <button
                type="button"
                className="secondary"
                disabled={saving}
                onClick={() => setCreating(false)}
              >
                {messages.cancel}
              </button>
            </div>
          </form>
        </section>
      )}

      <form
        className="pc-search-bar"
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          void load();
        }}
      >
        <div className="pc-field">
          <label htmlFor="standardSearch">{messages.searchStandards}</label>
          <input
            id="standardSearch"
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <button type="submit" className="secondary">
          {messages.searchStandards}
        </button>
      </form>

      {standards.length === 0 ? (
        <EmptyState icon="standard" title={messages.noStandards} headingLevel={2} />
      ) : (
        <DataTable
          caption={messages.standardsTitle}
          columns={columns}
          rows={standards}
          rowKey={(standard) => standard.id}
        />
      )}

      {nextCursor !== null && (
        <div className="pc-list-footer">
          <button type="button" className="secondary" onClick={() => void load(nextCursor)}>
            {messages.loadMore}
          </button>
        </div>
      )}
    </>
  );
}

export default function StandardsPage() {
  return (
    <OrganizationShell>
      {(state) => <StandardsSection key={state.organizationId} {...state} />}
    </OrganizationShell>
  );
}
