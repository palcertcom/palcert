import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import { standardsApi, type PdfPolicy } from '../../lib/api-client';
import { PdfPolicyEditor } from '../pdf-policy-editor';

const spec: PdfPolicy = {
  language: 'AR',
  kind: 'thesis',
  style: 'APA7',
  degree: 'MASTER',
  params: { startAt: 1 },
  rules: {
    'NUMBER.START': {
      enabled: true,
      standalone: false,
      customText: false,
      titleAr: 'الترقيم',
      titleEn: 'Numbers',
      fixAr: 'البدء',
      fixEn: 'Start',
    },
  },
};
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it('saves a draft with the organization, version and optimistic revision intact', async () => {
  const get = vi.spyOn(standardsApi, 'pdfPolicy').mockResolvedValue({ spec, templates: {} });
  const save = vi
    .spyOn(standardsApi, 'savePdfPolicy')
    .mockResolvedValue({ data: { revision: 5 }, etag: '"5"' });
  render(
    <PdfPolicyEditor
      ar
      org="school"
      standard="thesis"
      version="draft"
      revision={4}
      busy={false}
      editable
      mutate={async (action) => {
        await action();
      }}
    />,
  );
  fireEvent.click(screen.getByText('عرض الإعدادات'));
  fireEvent.change(await screen.findByLabelText('رقم البداية'), { target: { value: '7' } });
  expect(get).toHaveBeenCalledWith('school', 'thesis', 'draft');
  fireEvent.click(screen.getByText('حفظ قواعد الفحص في المسودة'));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith('school', 'thesis', 'draft', 4, {
      ...spec,
      params: { startAt: 7 },
    }),
  );
  expect(spec.params['startAt']).toBe(1);
});
it('does not offer writes for a published version', async () => {
  vi.spyOn(standardsApi, 'pdfPolicy').mockResolvedValue({ spec, templates: {} });
  render(
    <PdfPolicyEditor
      ar={false}
      org="journal"
      standard="article"
      version="published"
      revision={3}
      busy={false}
      editable={false}
      mutate={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByText('View settings'));
  await screen.findByText('Clone the version to a draft to edit.');
  expect(screen.queryByText('Save draft PDF rules')).toBeNull();
  expect(screen.getByRole('spinbutton').matches(':disabled')).toBe(true);
});
