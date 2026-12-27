import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import NewCheckPage from '@/app/[locale]/checks/new/page';
import { getChecksMessages } from '@/i18n/checks-messages';
import type * as ApiClient from '@/lib/api-client';

type ApiClientModule = typeof ApiClient;

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => '/en/checks/new',
  useParams: () => ({ locale: 'en' }),
}));

// The purchase panel has its own suite (check-billing.spec); here it only has
// to appear at the right moment.
vi.mock('@/components/check-billing', () => ({
  CheckPurchasePanel: ({ onConfirm }: { onConfirm: (quote: string) => void }) => (
    <button data-testid="purchase-panel" onClick={() => onConfirm('quote')}>
      Purchase
    </button>
  ),
}));

const api = vi.hoisted(() => ({
  prepare: vi.fn(),
  create: vi.fn(),
  remember: vi.fn(),
  documents: vi.fn(),
  organizations: vi.fn(),
  documentTypes: vi.fn(),
  standards: vi.fn(),
}));

vi.mock('@/lib/unified-check', () => ({ preparePdf: api.prepare, rememberPdf: api.remember }));
vi.mock('@/lib/api-client', async () => {
  const actual = await vi.importActual<ApiClientModule>('@/lib/api-client');
  return {
    ...actual,
    checksApi: { ...actual.checksApi, create: api.create },
    documentsApi: { ...actual.documentsApi, list: api.documents },
    catalogueApi: {
      organizations: api.organizations,
      documentTypes: api.documentTypes,
      standards: api.standards,
    },
  };
});

const en = getChecksMessages('en');

function next() {
  return screen.getByRole('button', { name: en.next });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.documents.mockResolvedValue({
    items: [
      {
        id: 'd-1',
        displayName: 'Thesis — final',
        status: 'ACTIVE',
        latestVersion: { id: 'v-1', status: 'READY', detectedFormat: 'PDF', versionNumber: 1 },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'old',
        displayName: 'Archived Word file',
        latestVersion: { id: 'v-word', status: 'READY', detectedFormat: 'DOCX' },
      },
      {
        id: 'd-2',
        displayName: 'Still processing',
        status: 'ACTIVE',
        latestVersion: { id: 'v-2', status: 'PROCESSING', versionNumber: 1 },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    nextCursor: null,
  });
  api.organizations.mockResolvedValue([
    {
      id: 'o-1',
      displayName: 'Birzeit University',
      slug: 'bzu',
      verificationStatus: 'VERIFIED',
      standardCount: 1,
    },
  ]);
  api.documentTypes.mockResolvedValue([
    {
      id: 't-1',
      organizationId: 'o-1',
      name: 'Thesis',
      nameAr: 'رسالة',
      systemCategory: 'THESIS',
      standardCount: 1,
    },
  ]);
  api.standards.mockResolvedValue([
    {
      id: 's-1',
      organizationId: 'o-1',
      organizationName: 'Birzeit University',
      documentTypeId: 't-1',
      documentTypeName: 'Thesis',
      code: 'BZU-THESIS',
      nameEn: 'Thesis format',
      nameAr: 'تنسيق الرسالة',
      standardVersionId: 'ver-1',
      versionLabel: '2026.1',
      ruleCount: 12,
    },
  ]);
});

describe('New check, step by step', () => {
  it('distinguishes language and citation profiles before purchase and retains the selected one', async () => {
    const common = {
      organizationId: 'o-1',
      documentTypeId: 't-1',
      standardVersionId: 'version',
      nameEn: 'History',
      nameAr: 'تاريخ',
      versionLabel: '1.6',
      ruleCount: 2,
    };
    api.standards.mockResolvedValueOnce([
      { ...common, id: 's-1', code: 'REF1.EN.APA7.PHD' },
      { ...common, id: 's-2', code: 'REF1.AR.CHICAGO18NB.PHD' },
    ]);
    render(<NewCheckPage />);
    await screen.findByRole('option', { name: 'Thesis — final' });
    fireEvent.change(screen.getByLabelText(en.chooseDocument), { target: { value: 'd-1' } });
    fireEvent.click(next());
    await screen.findByRole('option', { name: 'Birzeit University' });
    fireEvent.change(screen.getByLabelText(en.chooseOrganization), { target: { value: 'o-1' } });
    await screen.findByRole('option', { name: 'Thesis' });
    fireEvent.change(screen.getByLabelText(en.chooseDocumentType), { target: { value: 't-1' } });
    fireEvent.click(next());
    const language = await screen.findByLabelText('PDF language');
    fireEvent.change(language, { target: { value: 'EN' } });
    fireEvent.change(screen.getByLabelText('Citation style'), { target: { value: 'APA7' } });
    await screen.findByRole('option', { name: /English · APA 7/ });
    fireEvent.change(language, { target: { value: 'AR' } });
    fireEvent.change(screen.getByLabelText('Citation style'), { target: { value: 'CHICAGO18NB' } });
    expect(screen.getByRole('option', { name: /Arabic · Chicago 18 · Notes/ })).toBeInTheDocument();
    expect(screen.queryByTestId('purchase-panel')).toBeNull();
    fireEvent.change(screen.getByLabelText(en.chooseStandard), { target: { value: 's-2' } });
    fireEvent.click(next());
    expect(screen.getByText(/History 1.6 · Arabic · Chicago 18 · Notes/)).toBeInTheDocument();
    expect(screen.getByTestId('purchase-panel')).toBeInTheDocument();
  });

  it('offers only documents that finished processing, and waits for a choice', async () => {
    render(<NewCheckPage />);
    const select = await screen.findByLabelText(en.chooseDocument);
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Thesis — final' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('option', { name: 'Still processing' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Archived Word file' })).toBeNull();
    expect(next()).toBeDisabled();
    fireEvent.change(select, { target: { value: 'd-1' } });
    expect(next()).toBeEnabled();
  });

  it('walks through institution and standard, shows the choices, then the price', async () => {
    render(<NewCheckPage />);
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Thesis — final' })).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText(en.chooseDocument), { target: { value: 'd-1' } });
    fireEvent.click(next());

    expect(screen.getByRole('heading', { level: 2, name: en.stepInstitution })).toHaveFocus();
    expect(screen.queryByTestId('purchase-panel')).toBeNull();
    fireEvent.change(screen.getByLabelText(en.chooseOrganization), { target: { value: 'o-1' } });
    await waitFor(() => expect(api.documentTypes).toHaveBeenCalledWith('o-1'));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Thesis' })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(en.chooseDocumentType), { target: { value: 't-1' } });
    fireEvent.click(next());

    await waitFor(() => expect(api.standards).toHaveBeenCalledWith('t-1'));
    await waitFor(() => expect(screen.getByLabelText(en.chooseStandard)).not.toBeDisabled());
    fireEvent.change(screen.getByLabelText(en.chooseStandard), { target: { value: 's-1' } });
    fireEvent.click(next());

    expect(screen.getByRole('heading', { level: 2, name: en.stepConfirm })).toBeInTheDocument();
    expect(screen.getByText('Thesis — final')).toBeInTheDocument();
    expect(screen.getByText('Birzeit University')).toBeInTheDocument();
    expect(screen.getByText('Thesis format 2026.1')).toBeInTheDocument();
    expect(screen.getByTestId('purchase-panel')).toBeInTheDocument();
  });

  it('lets a choice be changed from the review, and says what is being changed', async () => {
    render(<NewCheckPage />);
    await waitFor(() =>
      expect(screen.getByRole('option', { name: 'Thesis — final' })).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText(en.chooseDocument), { target: { value: 'd-1' } });
    fireEvent.click(next());
    fireEvent.change(screen.getByLabelText(en.chooseOrganization), { target: { value: 'o-1' } });
    await waitFor(() => expect(screen.getByRole('option', { name: 'Thesis' })).toBeInTheDocument());
    fireEvent.change(screen.getByLabelText(en.chooseDocumentType), { target: { value: 't-1' } });
    fireEvent.click(next());
    await waitFor(() => expect(screen.getByLabelText(en.chooseStandard)).not.toBeDisabled());
    fireEvent.change(screen.getByLabelText(en.chooseStandard), { target: { value: 's-1' } });
    fireEvent.click(next());

    const changeDocument = screen
      .getAllByRole('button')
      .find((button) => button.textContent === `${en.change}: ${en.chooseDocument}`);
    expect(changeDocument).toBeDefined();
    fireEvent.click(changeDocument!);
    expect(screen.getByRole('heading', { level: 2, name: en.stepDocument })).toHaveFocus();
    expect(screen.getByLabelText(en.chooseDocument)).toHaveValue('d-1');
  });

  it('says plainly when no document is ready, and where to go', async () => {
    api.documents.mockResolvedValue({ items: [], nextCursor: null });
    render(<NewCheckPage />);
    expect(await screen.findByText(en.noReadyDocuments)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: en.goToDocuments })).toHaveAttribute(
      'href',
      '/en/documents',
    );
    expect(screen.queryByRole('option', { name: 'Archived Word file' })).toBeNull();
    expect(next()).toBeDisabled();
  });
});

it('filters PDF standards, clears old choices and uses only the selected profile for the comprehensive check', async () => {
  api.documents.mockResolvedValue({
    items: [
      {
        id: 'doc',
        displayName: 'PDF test',
        latestVersion: { id: 'v', status: 'READY', detectedFormat: 'PDF' },
      },
    ],
  });
  const item = {
    organizationId: 'o-1',
    documentTypeId: 't-1',
    standardVersionId: 'test-version',
    nameEn: 'Format',
    nameAr: 'تنسيق',
    versionLabel: '1.6',
    ruleCount: 4,
  };
  api.standards.mockResolvedValueOnce(
    [
      'REF1.EN.APA7.PDF.CE',
      'REF1.AR.APA7.PDF.CE',
      'REF1.AR.IEEE.PDF.CE',
      'IUG.PHD.EN.WORD.CE',
      'LEGACY',
      'REF1.EN.APA7.PDF.IUG.MASTER.CENG',
    ]
      .map((code, i) => ({ ...item, id: String(i), code }))
      .concat([{ ...item, id: 'foreign', code: 'REF1.EN.APA7.PDF.CE', organizationId: 'other' }]),
  );
  render(<NewCheckPage />);
  await screen.findByRole('option', { name: 'PDF test' });
  const choose = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  choose(en.chooseDocument, 'doc');
  fireEvent.click(next());
  await screen.findByRole('option', { name: 'Birzeit University' });
  choose(en.chooseOrganization, 'o-1');
  await screen.findByRole('option', { name: 'Thesis' });
  choose(en.chooseDocumentType, 't-1');
  fireEvent.click(next());
  await screen.findByLabelText('PDF language');
  expect(screen.getByLabelText(en.chooseStandard)).toBeDisabled();
  choose('PDF language', 'EN');
  expect(screen.queryByRole('option', { name: 'IEEE' })).toBeNull();
  choose('Citation style', 'APA7');
  expect(screen.getAllByRole('option', { name: /Format 1.6/ })).toHaveLength(1);
  choose(en.chooseStandard, '0');
  expect(screen.queryByLabelText('Thesis language')).toBeNull();
  expect(screen.getByText(/One USD 5 check/)).toBeVisible();
  choose('PDF language', 'AR');
  expect(next()).toBeDisabled();
  expect(screen.queryByLabelText('Thesis language')).toBeNull();
  choose('Citation style', 'IEEE');
  choose(en.chooseStandard, '2');
  expect(screen.getByLabelText('PDF language')).toHaveValue('AR');
  choose('Citation style', 'APA7');
  expect(next()).toBeDisabled();
  choose('PDF language', 'general');
  // The issuer's reserved code is an ordinary standard in this other tenant.
  choose(en.chooseStandard, '5');
  expect(next()).toBeEnabled();
  expect(screen.queryByText(/citation style is a requirement/i)).toBeNull();
  choose(en.chooseStandard, '4');
  expect(next()).toBeEnabled();

  choose('PDF language', 'EN');
  choose('Citation style', 'APA7');
  choose(en.chooseStandard, '0');
  fireEvent.click(next());
  api.prepare.mockRejectedValueOnce(new Error('PDF')).mockResolvedValueOnce({ ready: true });
  api.create.mockResolvedValue({ id: 'one' });
  const pay = screen.getByTestId('purchase-panel');
  fireEvent.click(pay);
  await screen.findByText(/No purchase was requested/);
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(pay);
  fireEvent.click(pay);
  await waitFor(() => expect(api.remember).toHaveBeenCalledTimes(1));
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledWith('v', '0', 'quote', expect.any(String));
  expect(api.prepare).toHaveBeenCalledWith(
    expect.objectContaining({
      organizationId: 'o-1',
      standardId: '0',
      standardVersionId: 'test-version',
      standardCode: 'REF1.EN.APA7.PDF.CE',
    }),
    expect.anything(),
    expect.any(Function),
  );
});
