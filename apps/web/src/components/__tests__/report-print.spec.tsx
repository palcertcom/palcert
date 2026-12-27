import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reportPages } from '@/lib/report-pages';
import { downloadPdf } from '@/lib/check-layout';
import { ReportActions } from '../report-print';

vi.mock('@/lib/report-pages', () => ({ reportPages: vi.fn() }));
vi.mock('@/lib/check-layout', () => ({ downloadPdf: vi.fn() }));

const pdf = new Blob(['report'], { type: 'application/pdf' });
const print = vi.fn();
const revoke = vi.fn();
const decode = vi.fn();
const pages = () =>
  Array.from(document.querySelectorAll('body > .pc-report-paper img'), (el) =>
    el.getAttribute('src'),
  );

beforeEach(() => {
  let n = 0;
  vi.stubGlobal('print', print);
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:sheet-' + ++n, revokeObjectURL: revoke });
  vi.stubGlobal(
    'Image',
    class {
      decode = decode;
    },
  );
  decode.mockResolvedValue(undefined);
  vi.mocked(reportPages).mockResolvedValue([new Blob(), new Blob()]);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it.each(['ar', 'en'] as const)(
  'shares one PDF and publishes only complete print pages in %s',
  async (locale) => {
    const ar = locale === 'ar';
    const make = vi.fn(async () => pdf);
    let finish!: () => void;
    decode.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    const { unmount } = render(
      <div>
        Billing <ReportActions name="report" make={make} locale={locale} />
      </div>,
    );
    const button = screen.getByRole('button', { name: ar ? 'طباعة التقرير' : 'Print report' });
    await waitFor(() => expect(decode).toHaveBeenCalledTimes(2));
    expect(button).toBeDisabled();
    expect(pages()).toEqual([]);
    expect(document.querySelector('.pc-report-paper')).not.toHaveTextContent('Billing');
    finish();
    await waitFor(() => expect(button).toBeEnabled());
    expect(pages()).toEqual(['blob:sheet-1', 'blob:sheet-2']);
    fireEvent.click(button);
    fireEvent.click(screen.getByRole('button', { name: /PDF/ }));
    expect(print).toHaveBeenCalledTimes(1);
    expect(reportPages).toHaveBeenCalledWith(pdf);
    expect(downloadPdf).toHaveBeenCalledWith(pdf, 'report.pdf');
    expect(make).toHaveBeenCalledTimes(1);
    unmount();
    expect(document.querySelector('.pc-report-paper')).toBeNull();
    expect(revoke).toHaveBeenCalledTimes(2);
  },
);

it('does not print partial results or the host page on failure and allows retry', async () => {
  decode.mockRejectedValueOnce(Error('image'));
  render(<ReportActions name="test" make={async () => pdf} locale="en" />);
  await screen.findByRole('alert');
  const button = screen.getByRole('button', { name: 'Print report' });
  expect(button).toBeDisabled();
  fireEvent.click(button);
  expect(print).not.toHaveBeenCalled();
  expect(pages()).toEqual([]);
  expect(screen.getByRole('button', { name: /PDF/ })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  await waitFor(() => expect(button).toBeEnabled());
  expect(pages()).toEqual(['blob:sheet-3', 'blob:sheet-4']);
});

it('invalidates the previous revision before preparing another', async () => {
  const { rerender } = render(<ReportActions name="a" make={async () => pdf} locale="en" />);
  await waitFor(() => expect(pages()).toHaveLength(2));
  rerender(
    <ReportActions
      name="b"
      make={async () => {
        throw Error('failed');
      }}
      locale="ar"
    />,
  );
  await screen.findByRole('alert');
  expect(pages()).toEqual([]);
  expect(revoke).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button', { name: /PDF/ })).toBeDisabled();
});
