import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import DocumentTypesPage from '@/app/[locale]/organizations/[organizationId]/document-types/page';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import StandardsPage from '@/app/[locale]/organizations/[organizationId]/standards/page';
import { getStandardsMessages } from '@/i18n/standards-messages';
import { getStandardTransferMessages } from '@/i18n/standard-transfer-messages';
import type * as ApiClient from '@/lib/api-client';

const access = vi.hoisted(() => new Set<string>());
const api = vi.hoisted(() => ({
  standards: vi.fn(),
  documentTypes: vi.fn(),
  createStandard: vi.fn(),
  deleteStandard: vi.fn(),
  deleteDocumentType: vi.fn(),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/ar/organizations/demo/standards',
  useParams: () => ({ locale: 'ar', organizationId: 'demo' }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('@/lib/api-client', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiClient>()),
  standardsApi: api,
}));
vi.mock('@/components/organization-shell', () => ({
  OrganizationShell: ({ children }: { children: (state: unknown) => unknown }) =>
    children({ organizationId: 'demo', locale: 'ar', permissions: access }),
}));
const m = getStandardsMessages('ar');
const transfer = getStandardTransferMessages('ar');
beforeEach(() => {
  vi.clearAllMocks();
  access.clear();
  access.add('standard:definition:read');
  api.standards.mockResolvedValue({ items: [], nextCursor: null });
  api.documentTypes.mockResolvedValue({ items: [{ id: 'type', name: 'PhD', status: 'ACTIVE' }] });
  api.createStandard.mockResolvedValue({ id: 'custom' });
});
describe('organization standard creation', () => {
  it('keeps the list read-only for a reader', async () => {
    render(<StandardsPage />);
    await waitFor(() => expect(api.standards).toHaveBeenCalled());
    expect(screen.queryByText('+ ' + m.newStandard)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(transfer.wordChoose)).not.toBeInTheDocument();
  });
  it('keeps a blank standard available without rule-writing permission', async () => {
    access.add('standard:definition:create');
    render(<StandardsPage />);
    fireEvent.click(screen.getByText('+ ' + m.newStandard));
    await screen.findByRole('option', { name: 'PhD' });
    expect(screen.queryByLabelText(transfer.wordChoose)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: m.create })).toBeDisabled();
  });
  it('creates a new typed definition and offers a direct link to add versions and rules', async () => {
    for (const permission of [
      'standard:definition:create',
      'standard:version:create',
      'standard:rule:write',
    ])
      access.add(permission);
    render(<StandardsPage />);
    expect(screen.getByLabelText(transfer.wordChoose)).toBeInTheDocument();
    fireEvent.click(screen.getByText('+ ' + m.newStandard));
    await screen.findByRole('option', { name: 'PhD' });
    fireEvent.change(screen.getByLabelText(m.standardCode), { target: { value: 'custom.phd' } });
    fireEvent.change(screen.getByLabelText(m.nameEn), { target: { value: 'Custom standard' } });
    fireEvent.change(screen.getByLabelText(m.nameAr), { target: { value: 'معيار خاص' } });
    fireEvent.click(screen.getByRole('button', { name: m.create }));
    expect(await screen.findByText(transfer.openCreated)).toHaveAttribute(
      'href',
      '/ar/organizations/demo/standards/custom',
    );
    expect(api.createStandard).toHaveBeenCalledExactlyOnceWith('demo', {
      documentTypeId: 'type',
      code: 'CUSTOM.PHD',
      nameEn: 'Custom standard',
      nameAr: 'معيار خاص',
    });
  });
  it('creates an independent Arabic notes and bibliography standard', async () => {
    access.add('standard:definition:create');
    render(<StandardsPage />);
    fireEvent.click(screen.getByText('+ ' + m.newStandard));
    await screen.findByRole('option', { name: 'PhD' });
    fireEvent.change(screen.getByLabelText(/لغة المعيار/), { target: { value: 'AR' } });
    fireEvent.change(screen.getByLabelText(/نمط التوثيق/), { target: { value: 'CHICAGO18NB' } });
    fireEvent.change(screen.getByLabelText(m.standardCode), { target: { value: 'history' } });
    fireEvent.change(screen.getByLabelText(m.nameEn), { target: { value: 'History' } });
    fireEvent.change(screen.getByLabelText(m.nameAr), { target: { value: 'التاريخ' } });
    fireEvent.click(screen.getByRole('button', { name: m.create }));
    await screen.findByText(m.saved);
    expect(screen.queryByText(transfer.openCreated)).toBeNull();
    expect(api.createStandard).toHaveBeenCalledExactlyOnceWith(
      'demo',
      expect.objectContaining({ code: 'REF1.AR.CHICAGO18NB.HISTORY' }),
    );
  });
});

it('prepares sixteen distinct PDF definitions without publishing', async () => {
  access.add('standard:definition:create');
  render(<StandardsPage />);
  fireEvent.click(screen.getByText('+ ' + m.newStandard));
  await screen.findByRole('option', { name: 'PhD' });
  const select = screen.getByLabelText('قالب معيار PDF') as HTMLSelectElement;
  expect(new Set(Array.from(select.options, (o) => o.value).filter(Boolean)).size).toBe(16);
  fireEvent.change(select, { target: { value: 'REF1.AR.IEEE.PDF' } });
  fireEvent.change(screen.getByLabelText(m.standardCode), { target: { value: 'ce' } });
  fireEvent.click(screen.getByRole('button', { name: m.create }));
  await screen.findByText(m.saved);
  expect(api.createStandard).toHaveBeenCalledExactlyOnceWith('demo', {
    documentTypeId: 'type',
    code: 'REF1.AR.IEEE.PDF.CE',
    nameAr: 'PDF · العربية · IEEE',
    nameEn: 'PDF · Arabic · IEEE',
  });
});

const emptyStandard = {
  id: 'new',
  code: 'TEST.EMPTY',
  versionCount: 0,
  nameEn: 'Unused',
  nameAr: 'فارغ',
  publishedVersionLabel: null,
  documentTypeName: 'Thesis',
  updatedAt: '2026-01-01T00:00:00.000Z',
};
const emptyType = {
  id: 'type',
  name: 'Thesis',
  nameAr: 'رسالة',
  systemCategory: 'THESIS',
  status: 'ACTIVE',
  standardCount: 0,
  updatedAt: emptyStandard.updatedAt,
};

it('requires confirmation, allows cancellation, and removes an empty standard using the version seen', async () => {
  access.add('standard:definition:archive');
  api.standards.mockResolvedValueOnce({ items: [emptyStandard], nextCursor: null });
  render(<StandardsPage />);
  const open = await screen.findByRole('button', { name: 'حذف المعيار TEST.EMPTY' });
  fireEvent.click(open);
  expect(screen.getByText(/سيُحذف/)).toHaveTextContent('TEST.EMPTY');
  fireEvent.click(screen.getByRole('button', { name: m.cancel }));
  expect(api.deleteStandard).not.toHaveBeenCalled();
  fireEvent.click(open);
  fireEvent.click(screen.getByRole('button', { name: 'حذف نهائي' }));
  await waitFor(() =>
    expect(api.deleteStandard).toHaveBeenCalledExactlyOnceWith(
      'demo',
      'new',
      emptyStandard.updatedAt,
    ),
  );
  await waitFor(() => expect(screen.queryByText('TEST.EMPTY')).not.toBeInTheDocument());
});
it('keeps delete hidden for read-only users even if the standard is empty', async () => {
  api.standards.mockResolvedValue({ items: [emptyStandard], nextCursor: null });
  render(<StandardsPage />);
  await screen.findByText('TEST.EMPTY');
  expect(screen.queryByRole('button', { name: /حذف/ })).toBeNull();
});
it('protects draft standards and linked document types from deletion', async () => {
  access.add('standard:definition:archive');
  access.add('standard:document-type:manage');
  api.standards.mockResolvedValue({
    items: [{ ...emptyStandard, versionCount: 1 }],
    nextCursor: null,
  });
  api.documentTypes.mockResolvedValue({
    items: [{ ...emptyType, standardCount: 1 }],
    nextCursor: null,
  });
  render(
    <>
      <StandardsPage />
      <DocumentTypesPage />
    </>,
  );
  await screen.findByText(/لوجود إصدارات/);
  await screen.findByText(/لارتباط النوع/);
  expect(screen.queryByRole('button', { name: /حذف/ })).toBeNull();
});
it('deletes an unlinked archived document type only after confirmation', async () => {
  access.add('standard:document-type:manage');
  api.documentTypes
    .mockResolvedValueOnce({ items: [{ ...emptyType, status: 'ARCHIVED' }], nextCursor: null })
    .mockResolvedValue({ items: [], nextCursor: null });
  render(<DocumentTypesPage />);
  fireEvent.click(await screen.findByRole('button', { name: /حذف نوع المستند/ }));
  expect(api.deleteDocumentType).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'حذف نهائي' }));
  await waitFor(() =>
    expect(api.deleteDocumentType).toHaveBeenCalledExactlyOnceWith(
      'demo',
      'type',
      emptyType.updatedAt,
    ),
  );
  await waitFor(() => expect(screen.queryByRole('button', { name: /حذف نوع المستند/ })).toBeNull());
});
it('requires a choice among multiple types and never prefixes a full matching code twice', async () => {
  access.add('standard:definition:create');
  api.documentTypes.mockResolvedValue({
    items: [{ ...emptyType, id: 'doctoral', name: 'PhD' }, emptyType],
  });
  render(<StandardsPage />);
  fireEvent.click(screen.getByText('+ ' + m.newStandard));
  await screen.findByRole('option', { name: 'Thesis' });
  const full = 'REF1.AR.APA7.PDF.IUG.MASTER.GEN';
  const code = screen.getByLabelText(m.standardCode);
  fireEvent.change(screen.getByLabelText('قالب معيار PDF'), {
    target: { value: 'REF1.AR.APA7.PDF' },
  });
  fireEvent.change(code, { target: { value: full } });
  const create = screen.getByRole('button', { name: m.create });
  expect(create).toBeDisabled();
  fireEvent.change(screen.getByLabelText(m.documentType), { target: { value: 'type' } });
  fireEvent.change(code, { target: { value: 'REF1.AR.APA7.PDF.' + full } });
  expect(create).toBeDisabled();
  fireEvent.change(code, { target: { value: full.replace('.AR.', '.EN.') } });
  expect(create).toBeDisabled();
  fireEvent.change(code, { target: { value: full } });
  fireEvent.click(create);
  await screen.findByText(m.saved);
  expect(api.createStandard).toHaveBeenCalledExactlyOnceWith(
    'demo',
    expect.objectContaining({ code: full, documentTypeId: 'type' }),
  );
});
