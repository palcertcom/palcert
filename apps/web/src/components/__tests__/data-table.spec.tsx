import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DataTable } from '../ui/data-table';
import { TableText, shorten } from '../ui/table-text';

vi.mock('next/navigation', () => ({ useParams: () => ({ locale: 'ar' }) }));

describe('Table disclosures', () => {
  it('counts graphemes without splitting marks or emoji', () => {
    expect(shorten('مُعتمَد', 1)).toBe('مُ…');
    expect(shorten('👩‍🎓abc', 1)).toBe('👩‍🎓…');
    expect(shorten('أَب', 2)).toBe('أَب');
  });

  it('keeps links, actions and numeric values intact when toggling a row', () => {
    const name = 'معيار تنسيق الرسائل';
    const amount = '12345678901234567890.00';
    const callback = vi.fn();
    render(
      <DataTable
        rows={[name]}
        rowKey={(v) => v}
        caption="المعايير"
        columns={[
          { key: 'name', primary: true, header: 'الاسم', maxChars: 5, cell: (v) => <bdi>{v}</bdi> },
          { key: 'price', header: 'السعر', maxChars: 4, cell: () => amount },
          {
            key: 'action',
            header: 'الإجراء',
            cell: () => (
              <button type="button" onClick={callback}>
                إدارة
              </button>
            ),
          },
        ]}
      />,
    );
    expect(screen.getByText('معيار…')).toHaveAttribute('aria-hidden', 'true');
    expect(screen.getByTitle(name)).toBeInTheDocument();
    const button = screen.getByRole('button', { name: /عرض التفاصيل/ });
    const action = screen.getByRole('button', { name: 'إدارة' });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByTitle(name)).toBeNull();
    expect(screen.getByText(amount)).toBeInTheDocument();
    fireEvent.click(action);
    expect(callback).toHaveBeenCalledOnce();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByTitle(name)).toBeInTheDocument();
  });

  it('opens long specialised cells by touch and keeps a full print value', () => {
    const text = 'تنسيق أطروحات الدكتوراه باللغة الإنجليزية في هندسة الحاسوب';
    render(<TableText text={text} />);
    const button = screen.getByRole('button', { name: text });
    expect(button.textContent).toMatch(/…$/);
    expect(screen.getByText(text)).toHaveClass('pc-table-text');
    fireEvent.click(button);
    expect(button.textContent).toBe(text);
    fireEvent.click(button);
    expect(button.textContent).toMatch(/…$/);
  });
});
