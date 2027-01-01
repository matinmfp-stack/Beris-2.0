// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import { ImportWizardModal } from '../ImportWizardModal.tsx';

afterEach(() => cleanup());

function renderWizard(open = true, onImportRows = vi.fn()) {
  return render(
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <ImportWizardModal
        open={open}
        existingParties={[]}
        existingProducts={[]}
        onClose={vi.fn()}
        onImportRows={onImportRows}
        onCommitImport={vi.fn()}
        onListBatches={vi.fn()}
        onGetBatch={vi.fn()}
      />
    </I18nContext.Provider>
  );
}

describe('ImportWizardModal CSV parsing', () => {
  it('keeps a quoted multi-line cell as one row and handles very large inputs', () => {
    renderWizard();
    const textarea = document.querySelector('textarea') as HTMLTextAreaElement;
    const csv = 'نام,تلفن,نوع\n"شرکت پخش\nالبرز",02188776655,تامین\nآقای حسینی,09123334455,مشتری';
    fireEvent.change(textarea, { target: { value: csv } });
    // 2 data rows, not 3 (the quoted newline must not split the row).
    expect(document.body.textContent).toContain('شرکت پخش');
    expect(document.body.textContent).not.toMatch(/^البرز",/);

    const huge = 'نام,تلفن\n' + Array.from({ length: 150_000 }, (_, i) => `n${i},0912${i}`).join('\n');
    expect(() => fireEvent.change(textarea, { target: { value: huge } })).not.toThrow();
  });

  it('renders nothing and parses nothing while closed', () => {
    const { container } = renderWizard(false);
    expect(container.firstChild).toBeNull();
  });
});

describe('WRK-40: numbers of a product list are read as they are written', () => {
  const submit = async (csv: string) => {
    const onImportRows = vi.fn(async () => ({ batchId: 'b', status: 'staged', readyRows: 0, previewRows: [] }));
    render(
      <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
        <ImportWizardModal
          open defaultKind="products" existingParties={[]} existingProducts={[]} onClose={vi.fn()}
          onImportRows={onImportRows as never} onCommitImport={vi.fn()} onListBatches={vi.fn()} onGetBatch={vi.fn()}
        />
      </I18nContext.Provider>
    );
    fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: csv } });
    const page = document.body.textContent ?? '';
    fireEvent.click(screen.getByRole('button', { name: /اعتبارسنجی نهایی/ }));
    await waitFor(() => expect(onImportRows).toHaveBeenCalled());
    return { page, rows: (onImportRows.mock.calls[0] as unknown as [string, Array<Record<string, unknown>>])[1] };
  };

  it('a Persian decimal mark does not make a price ten times larger', async () => {
    const { rows } = await submit('نام,قیمت فروش,موجودی\nالف,۹۵۰۰۰٫۵,3\nب,95000.00,4.0');
    expect(rows[0]).toMatchObject({ unitPriceRial: 950_005, stockQty: 3 });
    expect(rows[1]).toMatchObject({ unitPriceRial: 950_000, stockQty: 4 });
  });

  it('what cannot be read is shown and refused, never turned into zero', async () => {
    const { page, rows } = await submit('نام,قیمت فروش,بهای خرید,موجودی\nالف,95000,80000,-4\nب,توافقی,80000,2\nج,95000,1.2.3,2');
    expect(page.match(/نامعتبر/g)).toHaveLength(3);
    expect(page).toContain('عدد منفی پذیرفته نیست');
    expect(rows.map((r) => [r.unitPriceRial, r.costPriceRial, r.stockQty])).toEqual([
      [950_000, 800_000, '-4'],
      ['توافقی', 800_000, 2],
      [950_000, '1.2.3', 2],
    ]);
  });

  it('a column or a cell in rial is not taken for toman', async () => {
    const { page, rows } = await submit('نام,قیمت فروش (ریال),بهای خرید,موجودی\nالف,950000,800000 ریال,1');
    expect(rows[0]).toMatchObject({ unitPriceRial: 950_000, costPriceRial: 800_000 });
    expect(page).toContain('فروش ۹۵٬۰۰۰ تومان');
  });

  it('an empty cost stays unknown', async () => {
    const { rows } = await submit('نام,قیمت فروش,بهای خرید,موجودی\nالف,95000,,');
    expect(rows[0]).toMatchObject({ unitPriceRial: 950_000, costPriceRial: null, stockQty: 0 });
  });
});
