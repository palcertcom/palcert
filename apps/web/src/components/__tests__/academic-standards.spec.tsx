import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AcademicStandards } from '../academic-standards';
const api = vi.hoisted(() => ({
  resolveAcademic: vi.fn(),
  deriveAcademic: vi.fn(),
  createStandard: vi.fn(),
}));
vi.mock('@/lib/api-client', () => ({ standardsApi: api, ApiError: class extends Error {} }));
const props = {
  organizationId: 'campus',
  canDerive: true,
  types: [
    {
      id: 'thesis',
      name: 'Thesis',
      nameAr: 'رسالة',
      status: 'ACTIVE',
      description: null,
      descriptionAr: null,
      systemCategory: 'THESIS',
      standardCount: 1,
      createdAt: '',
      updatedAt: '',
    },
  ],
  onCreated: vi.fn(),
};
const match = {
  versionId: 'parent',
  standardId: 'institution',
  versionLabel: '1',
  code: 'ACAD1.FORMAT.EN.MASTER',
  rules: [
    {
      ruleCode: 'AR.MIN',
      titleEn: 'Minimum',
      titleAr: 'حد',
      expected: { type: 'NUMBER', number: 200 },
      unit: 'WORDS',
      operator: 'GREATER_THAN_OR_EQUAL',
    },
  ],
};
function set(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function choose() {
  set('Document type', 'thesis');
  set('Document language', 'EN');
  set('Standard family code', 'format');
  set('Degree code', 'master');
}
describe('academic standards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  it('creates a general standard with an explicit language and document type', async () => {
    api.resolveAcademic.mockResolvedValue({ match: null });
    api.createStandard.mockResolvedValue({ id: 'root' });
    render(<AcademicStandards {...props} locale="en" />);
    choose();
    fireEvent.click(screen.getByText('Preview current standard'));
    await screen.findByText('Create institution standard');
    set('Arabic name', 'تنسيق');
    set('English name', 'Formatting');
    fireEvent.click(screen.getByText('Create institution standard'));
    await screen.findByText('Open new standard');
    expect(api.createStandard).toHaveBeenCalledWith(
      'campus',
      expect.objectContaining({ code: match.code, documentTypeId: 'thesis' }),
    );
  });
  it('previews before creating and sends only the explicit override and source identity', async () => {
    api.resolveAcademic.mockResolvedValue({ match });
    api.deriveAcademic.mockResolvedValue({ standardId: 'specific', versionId: 'draft' });
    render(<AcademicStandards {...props} locale="en" />);
    choose();
    set('Program code (optional)', 'cse');
    expect(screen.getByText('Preview current standard')).toBeDisabled();
    set('Faculty code (optional)', 'eng');
    fireEvent.click(screen.getByText('Preview current standard'));
    await screen.findByText('Create specialized draft');
    expect(api.resolveAcademic).toHaveBeenCalledWith('campus', {
      documentTypeId: 'thesis',
      code: match.code + '.ENG.CSE',
    });
    expect(api.deriveAcademic).not.toHaveBeenCalled();
    set('Arabic name', 'هندسة');
    set('English name', 'Engineering');
    set('Version label', '2');
    set('Numeric rule', 'AR.MIN');
    set('New value', '240');
    set('Override reference', 'Decision 12');
    fireEvent.click(screen.getByText('Create specialized draft'));
    await waitFor(() =>
      expect(screen.getByText('Open new standard')).toHaveAttribute(
        'href',
        '/en/organizations/campus/standards/specific/versions/draft',
      ),
    );
    expect(api.deriveAcademic).toHaveBeenCalledWith('campus', {
      code: match.code + '.ENG.CSE',
      documentTypeId: 'thesis',
      nameAr: 'هندسة',
      nameEn: 'Engineering',
      versionLabel: '2',
      sourceVersionId: 'parent',
      reference: 'Decision 12',
      value: 240,
      ruleCode: 'AR.MIN',
    });
    set('Degree code', 'PHD');
    expect(screen.queryByText('Open new standard')).toBeNull();
  });
  it('does not offer a write action without permission and localizes the preview', async () => {
    api.resolveAcademic.mockResolvedValue({ match });
    render(<AcademicStandards {...props} canDerive={false} locale="ar" />);
    set('نوع المستند', 'thesis');
    set('لغة المستند', 'EN');
    set('رمز مجموعة المعايير', 'FORMAT');
    set('رمز الدرجة', 'MASTER');
    set('رمز الكلية (اختياري)', 'ENG');
    fireEvent.click(screen.getByText('معاينة المعيار الساري'));
    await screen.findByText('الإصدار الساري');
    expect(screen.queryByText('إنشاء مسودة مخصصة')).toBeNull();
  });
});
