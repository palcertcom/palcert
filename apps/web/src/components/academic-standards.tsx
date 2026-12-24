'use client';

import { TableText } from './ui/table-text';
import type { AcademicMatch, RuleDefinition } from '@palcert/contracts';
import Link from 'next/link';
import { useState } from 'react';
import type { Locale } from '@/i18n/locales';
import { standardsApi, ApiError, type DocumentTypeResponse } from '@/lib/api-client';

function display(rule: RuleDefinition): string {
  const v = rule.expected;
  switch (v.type) {
    case 'NUMBER':
      return String(v.number);
    case 'NUMBER_RANGE':
      return String(v.min) + ' – ' + String(v.max);
    case 'BOOLEAN':
      return String(v.boolean);
    case 'STRING':
      return v.text;
    case 'STRING_LIST':
    case 'NUMBER_LIST':
      return v.values.join(', ');
    case 'PATTERN':
      return v.pattern + ' ' + (v.argument ?? '');
    case 'NONE':
      return '—';
  }
}

export function AcademicStandards({
  locale,
  organizationId,
  types,
  canDerive,
  onCreated,
}: {
  locale: Locale;
  organizationId: string;
  types: DocumentTypeResponse[];
  canDerive: boolean;
  onCreated: () => void;
}) {
  const ar = locale === 'ar';
  const [scope, setScope] = useState({
    documentTypeId: '',
    family: '',
    language: '',
    degree: '',
    faculty: '',
    program: '',
  });
  const [match, setMatch] = useState<AcademicMatch | null | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState('');
  const [choice, setChoice] = useState('');
  const [value, setValue] = useState('');
  const base = '/' + locale + '/organizations/' + organizationId + '/standards/';
  const code = [
    'ACAD1',
    scope.family,
    scope.language,
    scope.degree,
    ...(scope.faculty ? [scope.faculty] : []),
    ...(scope.program ? [scope.program] : []),
  ].join('.');
  const invalid = code.length > 64 || Boolean(scope.program && !scope.faculty);
  const current = match?.rules.find((r) => r.ruleCode === choice);
  const exact = match?.code === code;
  const general = !scope.faculty;
  const labels = {
    family: ar ? 'رمز مجموعة المعايير' : 'Standard family code',
    degree: ar ? 'رمز الدرجة' : 'Degree code',
    faculty: ar ? 'رمز الكلية (اختياري)' : 'Faculty code (optional)',
    program: ar ? 'رمز البرنامج (اختياري)' : 'Program code (optional)',
  };
  function change(key: keyof typeof scope, next: string) {
    setScope({ ...scope, [key]: next });
    setMatch(undefined);
    setChoice('');
    setValue('');
    setError('');
    setLink('');
  }
  function failure(e: unknown) {
    setError(
      e instanceof ApiError && (e.code === 'CONFLICT' || e.code === 'STANDARD_CODE_TAKEN')
        ? ar
          ? 'النطاق موجود أو تغيّر الإصدار. راجع المعايير وأعد المعاينة.'
          : 'Scope taken or version changed. Check existing standards and preview again.'
        : ar
          ? 'تعذّر إتمام الطلب. تحقق من النطاق والقيم والصلاحيات.'
          : 'Request failed. Check the scope, values and permissions.',
    );
  }
  async function preview() {
    setPending(true);
    setError('');
    setLink('');
    setChoice('');
    setValue('');
    setMatch(undefined);
    try {
      const result = await standardsApi.resolveAcademic(organizationId, {
        code,
        documentTypeId: scope.documentTypeId,
      });
      setMatch(result.match);
    } catch (e) {
      failure(e);
    } finally {
      setPending(false);
    }
  }
  async function save(form: FormData) {
    const nameEn = String(form.get('nameEn') ?? '').trim();
    const nameAr = String(form.get('nameAr') ?? '').trim();
    const target = { code, documentTypeId: scope.documentTypeId, nameEn, nameAr };
    setError('');
    setPending(true);
    try {
      if (match === null && general) {
        const item = await standardsApi.createStandard(organizationId, target);
        setLink(base + item.id);
      } else if (
        match &&
        !exact &&
        current?.expected.type === 'NUMBER' &&
        value.trim() &&
        Number.isFinite(Number(value))
      ) {
        const item = await standardsApi.deriveAcademic(organizationId, {
          ...target,
          sourceVersionId: match.versionId,
          versionLabel: String(form.get('versionLabel') ?? ''),
          ruleCode: choice,
          value: Number(value),
          reference: String(form.get('reference') ?? ''),
        });
        setLink(base + item.standardId + '/versions/' + item.versionId);
      } else {
        return;
      }
      onCreated();
    } catch (e) {
      failure(e);
    } finally {
      setPending(false);
    }
  }
  return (
    <details className="pc-card">
      <summary className="pc-card-title">
        {ar ? 'معايير المؤسسة والكلية والبرنامج' : 'Institution, faculty and program standards'}
      </summary>
      <p>
        {ar
          ? 'ابدأ بنوع المستند واللغة والدرجة. أضف رمز الكلية والبرنامج لمعاينة القواعد الموروثة. استخدم حروفًا إنجليزية وأرقامًا للرموز.'
          : 'Choose the document type, language and degree. Add faculty and program codes to preview inherited rules. Use letters A–Z and digits in codes.'}
      </p>
      <form
        className="pc-form"
        onSubmit={(e) => {
          e.preventDefault();
          void preview();
        }}
      >
        <fieldset disabled={pending}>
          <label className="pc-field">
            {ar ? 'نوع المستند' : 'Document type'}
            <select
              required
              value={scope.documentTypeId}
              onChange={(e) => change('documentTypeId', e.target.value)}
            >
              <option value="">—</option>
              {types.map((t) => (
                <option key={t.id} value={t.id}>
                  {ar ? t.nameAr || t.name : t.name}
                </option>
              ))}
            </select>
          </label>
          <label className="pc-field">
            {ar ? 'لغة المستند' : 'Document language'}
            <select
              required
              value={scope.language}
              onChange={(e) => change('language', e.target.value)}
            >
              <option value="">—</option>
              <option value="AR">{ar ? 'العربية' : 'Arabic'}</option>
              <option value="EN">{ar ? 'الإنجليزية' : 'English'}</option>
            </select>
          </label>
          {(['family', 'degree', 'faculty', 'program'] as const).map((key, i) => (
            <label key={key} className="pc-field">
              {labels[key]}
              <input
                dir="ltr"
                value={scope[key]}
                required={i < 2}
                maxLength={32}
                pattern="[A-Z0-9]+"
                placeholder={['FORMAT', 'MASTER', 'ENG', 'CSE'][i]}
                onChange={(e) => change(key, e.target.value.toUpperCase())}
              />
            </label>
          ))}
        </fieldset>
        {invalid ? (
          <p role="alert">
            {ar
              ? 'حدّد الكلية للبرنامج واجعل الرمز الكامل في حدود 64 حرفًا.'
              : 'A program requires a faculty. Keep the full code within 64 characters.'}
          </p>
        ) : (
          <p>
            <bdi>{code}</bdi>
          </p>
        )}
        <button type="submit" disabled={pending || invalid}>
          {ar ? 'معاينة المعيار الساري' : 'Preview current standard'}
        </button>
      </form>
      {match === null && (
        <p role="status">
          {ar
            ? 'لم يُعثر على إصدار منشور سارٍ. أنشئ معيار المؤسسة أو انشر مسودته أولًا.'
            : 'No effective published version. Create the institution standard or publish its draft first.'}
        </p>
      )}
      {match && (
        <>
          <h3>
            {ar ? 'الإصدار الساري' : 'Effective version'}{' '}
            <Link href={base + match.standardId + '/versions/' + match.versionId}>
              <bdi>
                {match.code} · {match.versionLabel}
              </bdi>
            </Link>
          </h3>
          <div style={{ overflowX: 'auto' }}>
            <table className="pc-table">
              <thead>
                <tr>
                  <th>{ar ? 'القاعدة' : 'Rule'}</th>
                  <th>{ar ? 'العملية' : 'Operator'}</th>
                  <th>{ar ? 'القيمة الحالية' : 'Current value'}</th>
                  <th>{ar ? 'بعد التخصيص' : 'Proposed value'}</th>
                </tr>
              </thead>
              <tbody>
                {match.rules.map((r) => (
                  <tr key={r.ruleCode}>
                    <td>
                      <TableText text={ar ? r.titleAr : r.titleEn} /> <bdi>{r.ruleCode}</bdi>
                    </td>
                    <td>{r.operator}</td>
                    <td>
                      {display(r)} {r.unit}
                    </td>
                    <td>
                      {r.ruleCode === choice && value !== '' ? (
                        <strong>
                          {value} {r.unit}
                        </strong>
                      ) : (
                        display(r)
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {!link && ((match === null && general) || (match && !exact && canDerive)) && (
        <form
          className="pc-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save(new FormData(e.currentTarget));
          }}
        >
          <fieldset disabled={pending}>
            <label className="pc-field">
              {ar ? 'اسم المعيار بالعربية' : 'Arabic name'}
              <input dir="rtl" name="nameAr" minLength={2} maxLength={200} required />
            </label>
            <label className="pc-field">
              {ar ? 'اسم المعيار بالإنجليزية' : 'English name'}
              <input dir="ltr" name="nameEn" minLength={2} maxLength={200} required />
            </label>
            {match && (
              <>
                <p>
                  {ar
                    ? 'ترث المسودة جميع قواعد الإصدار وفترة سريانه. التغييرات اللاحقة في الأصل لا تنتقل تلقائيًا. راجع العناوين والإرشادات قبل النشر.'
                    : 'The draft copies all rules and effective dates. Later parent edits do not propagate. Review rule labels and guidance before publishing.'}
                </p>
                <label className="pc-field">
                  {ar ? 'الإصدار' : 'Version label'}
                  <input name="versionLabel" maxLength={40} required />
                </label>
                <label className="pc-field">
                  {ar ? 'القاعدة العددية' : 'Numeric rule'}
                  <select
                    required
                    value={choice}
                    onChange={(e) => {
                      setChoice(e.target.value);
                      setValue('');
                    }}
                  >
                    <option value="">—</option>
                    {match.rules
                      .filter((r) => r.expected.type === 'NUMBER')
                      .map((r) => (
                        <option key={r.ruleCode} value={r.ruleCode}>
                          {r.ruleCode} · {display(r)} {r.unit}
                        </option>
                      ))}
                  </select>
                </label>
                <label className="pc-field">
                  {ar ? 'القيمة الجديدة' : 'New value'}
                  <input
                    type="number"
                    step={current?.unit === 'WORDS' ? 1 : 'any'}
                    required
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <label className="pc-field">
                  {ar ? 'مرجع قرار التخصيص' : 'Override reference'}
                  <input name="reference" maxLength={500} required />
                </label>
              </>
            )}
            <button
              type="submit"
              disabled={
                pending ||
                Boolean(
                  match &&
                  (!choice ||
                    !value ||
                    (current?.expected.type === 'NUMBER' &&
                      current.expected.number === Number(value))),
                )
              }
            >
              {match
                ? ar
                  ? 'إنشاء مسودة مخصصة'
                  : 'Create specialized draft'
                : ar
                  ? 'إنشاء معيار المؤسسة'
                  : 'Create institution standard'}
            </button>
          </fieldset>
        </form>
      )}
      {link && (
        <p role="status">
          <Link href={link}>{ar ? 'فتح المعيار الجديد' : 'Open new standard'}</Link>
        </p>
      )}
      {error && (
        <p role="alert" className="pc-alert pc-alert-error">
          {error}
        </p>
      )}
    </details>
  );
}
