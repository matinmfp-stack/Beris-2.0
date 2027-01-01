// @vitest-environment jsdom
// Five hundred goods from a price list: pasted as it is in the spreadsheet, read column by column, and confirmed
// with the figures on screen.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { ImportWizardModal, type ImportStageResult } from '../ImportWizardModal.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { ProductFormModal } from '../ProductFormModal.tsx';
import { appSnapshot } from './appTestKit.tsx';

afterEach(cleanup);

const staged = (over: Partial<ImportStageResult> = {}): ImportStageResult => ({
  batchId: 'b1', kind: 'products', status: 'staged', totalRows: 3, readyRows: 3, duplicateRows: 0, invalidRows: 0, previewRows: [], ...over,
});
function wizard(props: Partial<Parameters<typeof ImportWizardModal>[0]> = {}) {
  const onImportRows = vi.fn(async () => staged());
  const view = (extra: Partial<Parameters<typeof ImportWizardModal>[0]> = {}) => (
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <ImportWizardModal
        open defaultKind="products" existingParties={[]} existingProducts={[]} onClose={vi.fn()}
        onImportRows={onImportRows as never} onCommitImport={vi.fn()} onListBatches={vi.fn()} onGetBatch={vi.fn()} {...props} {...extra}
      />
    </I18nContext.Provider>
  );
  const rendered = render(view());
  return { onImportRows, rerender: (extra: Partial<Parameters<typeof ImportWizardModal>[0]>) => rendered.rerender(view(extra)) };
}
const paste = (text: string) => fireEvent.change(document.querySelector('textarea') as HTMLTextAreaElement, { target: { value: text } });
const check = () => fireEvent.click(screen.getByRole('button', { name: /بررسی نهایی/ }));
const sent = (onImportRows: ReturnType<typeof vi.fn>) =>
  onImportRows.mock.calls[0] as unknown as [string, Array<Record<string, unknown>>, string, { postOpeningStock: boolean } | undefined];
const LIST = 'نام کالا\tبارکد\tدسته\tبرند\tواحد\tقیمت خرید\tقیمت فروش\tموجودی\nبرنج طارم\t۶۲۶۰۰۱\tبرنج\tبامداد\tکیسه\t820000\t950000\t40\nنمک\t\tادویه\t\tبسته\t\t12000\t';

describe('a price list pasted from a spreadsheet', () => {
  it('is read with its category, brand and barcode, and the barcode is not taken for the code', async () => {
    const { onImportRows } = wizard();
    paste(LIST);
    check();
    await waitFor(() => expect(onImportRows).toHaveBeenCalled());
    const [kind, rows] = sent(onImportRows);
    expect(kind).toBe('products');
    expect(rows[0]).toMatchObject({
      name: 'برنج طارم', barcode: '۶۲۶۰۰۱', category: 'برنج', brand: 'بامداد', unit: 'کیسه', costPriceRial: 8_200_000, unitPriceRial: 9_500_000, stockQty: 40,
    });
    expect(rows[0].sku).toBeUndefined();
    expect(rows[1]).toMatchObject({ name: 'نمک', category: 'ادویه', unit: 'بسته', costPriceRial: null, unitPriceRial: 120_000, stockQty: 0 });
  });

  it('a column the list does not have is not guessed from its place', async () => {
    const { onImportRows } = wizard();
    paste('نام کالا,دسته,واحد\nنمک,ادویه,بسته');
    expect(document.body.textContent).not.toContain('نامعتبر');
    check();
    await waitFor(() => expect(onImportRows).toHaveBeenCalled());
    expect(sent(onImportRows)[1][0]).toMatchObject({ name: 'نمک', category: 'ادویه', unit: 'بسته', unitPriceRial: 0, stockQty: 0 });
  });

  it('says which columns it found, and lets a person change one', () => {
    wizard();
    paste(LIST);
    const found = screen.getByRole('list', { name: 'ستون‌های شناخته‌شده' }).textContent ?? '';
    for (const field of ['نام کالا', 'بارکد', 'دسته', 'برند', 'واحد', 'بهای خرید', 'قیمت فروش', 'موجودی اولیه']) expect(found).toContain(field);
    expect(screen.queryByLabelText('ستون دسته')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'تغییر ستون‌ها' }));
    expect((screen.getByLabelText('ستون دسته') as HTMLSelectElement).value).toBe('2');
  });

  it('without a heading row keeps its first product', async () => {
    const { onImportRows } = wizard();
    paste('نمک,12000\nشکر,60000');
    expect((screen.getByRole('checkbox', { name: 'ردیف اول عنوان ستون‌هاست' }) as HTMLInputElement).checked).toBe(false);
    check();
    await waitFor(() => expect(onImportRows).toHaveBeenCalled());
    expect(sent(onImportRows)[1].map((row) => [row.name, row.unitPriceRial])).toEqual([['نمک', 120_000], ['شکر', 600_000]]);
  });

  it('a code column beside the name is not taken for the name, nor a discount for the price', async () => {
    const { onImportRows } = wizard();
    paste('نام کالا,کد کالا,تخفیف,قیمت فروش\nنمک,N-1,5,12000');
    check();
    await waitFor(() => expect(onImportRows).toHaveBeenCalled());
    expect(sent(onImportRows)[1][0]).toMatchObject({ name: 'نمک', sku: 'N-1', unitPriceRial: 120_000 });
  });

  it('has no dot beside a digit', () => {
    wizard();
    paste(LIST);
    expect(document.body.textContent ?? '').not.toMatch(/[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/);
  });
});

describe('the opening stock of a pasted list', () => {
  it('goes in unless the person says no, and the answer is sent with the list', async () => {
    const first = wizard();
    paste(LIST);
    const box = screen.getByRole('checkbox', { name: /موجودی اولیه هم ثبت شود/ }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    check();
    await waitFor(() => expect(first.onImportRows).toHaveBeenCalled());
    expect(sent(first.onImportRows)[3]).toEqual({ postOpeningStock: true });
    cleanup();

    const second = wizard();
    paste(LIST);
    fireEvent.click(screen.getByRole('checkbox', { name: /موجودی اولیه هم ثبت شود/ }));
    check();
    await waitFor(() => expect(second.onImportRows).toHaveBeenCalled());
    expect(sent(second.onImportRows)[3]).toEqual({ postOpeningStock: false });
  });

  it('is not asked about where no row has one', () => {
    wizard();
    paste('نام کالا,قیمت فروش\nنمک,12000');
    expect(screen.queryByRole('checkbox', { name: /موجودی اولیه/ })).toBeNull();
  });

  it('is said with its value before anything is saved', async () => {
    const onImportRows = vi.fn(async () => staged({ openingStock: { rows: 2, valueRial: 75_000_000, withoutCost: 1 } }));
    wizard({ onImportRows: onImportRows as never });
    paste(LIST);
    check();
    const said = await screen.findByText(/موجودی اولیهٔ ۲ کالا/);
    expect(said.textContent).toContain('۷٬۵۰۰٬۰۰۰ تومان');
    expect(screen.getByText(/۱ کالا بهای خرید ندارد/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'ثبت ۳ کالا و موجودی اولیه' })).toBeTruthy();
  });
});

describe('after the list is saved', () => {
  const commitOf = (reviewRows: Array<{ rowIndex: number; name: string; openingStockQty: number; reason: string[] }>) => ({
    batchId: 'b1', status: 'committed' as const, importedCount: 3, duplicatesSkipped: 0, invalidSkipped: 0,
    reviewRequiredCount: reviewRows.length, reviewRows, openingStock: { products: 1, valueRial: 75_000_000 }, replayed: false,
  });
  const save = async (reviewRows: Parameters<typeof commitOf>[0]) => {
    const onClose = vi.fn();
    const onCommitImport = vi.fn(async () => commitOf(reviewRows));
    wizard({ onClose, onCommitImport: onCommitImport as never });
    paste(LIST);
    check();
    fireEvent.click(await screen.findByRole('button', { name: /^ثبت ۳ کالا/ }));
    await waitFor(() => expect(onCommitImport).toHaveBeenCalledWith('b1'));
    return onClose;
  };

  it('the goods left to complete are named, with the reason, before the window closes', async () => {
    const onClose = await save([{ rowIndex: 2, name: 'نمک', openingStockQty: 10, reason: ['موجودی اولیه ثبت نشد چون بهای خرید ندارد.'] }]);
    expect(await screen.findByRole('heading', { name: '۳ کالا ثبت شد' })).toBeTruthy();
    expect(screen.getByText(/موجودی اولیهٔ ۱ کالا/).textContent).toContain('۷٬۵۰۰٬۰۰۰ تومان');
    expect(screen.getByText('نمک')).toBeTruthy();
    expect(screen.getByText(/بهای خرید ندارد/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'بستن' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('with nothing left to complete the window closes', async () => {
    const onClose = await save([]);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe('the list that is opened', () => {
  it('is the one asked for, each time it opens', () => {
    const { rerender } = wizard({ defaultKind: 'parties' });
    expect(screen.getByRole('button', { name: 'مشتریان و تأمین‌کنندگان' }).getAttribute('aria-pressed')).toBe('true');
    rerender({ open: false });
    rerender({ open: true, defaultKind: 'products' });
    expect(screen.getByRole('button', { name: 'کالاها' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('heading', { name: 'ورود گروهی از فهرست' })).toBeTruthy();
  });
});

describe('the way to a list of goods', () => {
  const goodsPage = (onImportProducts?: () => void) => render(
    <ProductCatalogView
      workspace={appSnapshot({ products: [] }) as unknown as WorkspaceSnapshot} searchQuery=""
      onOrderRestock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()} onAdjustStock={vi.fn(async () => {})}
      onGenerateLowStockDraft={vi.fn(async () => {})} onSaveSupplierLink={vi.fn(async () => {})} onDeleteSupplierLink={vi.fn(async () => {})}
      onImportProducts={onImportProducts}
    />
  );

  it('is on the goods page, beside the new product, for those who may use it', () => {
    const onImportProducts = vi.fn();
    goodsPage(onImportProducts);
    fireEvent.click(screen.getByRole('button', { name: 'ورود گروهی از فهرست' }));
    expect(onImportProducts).toHaveBeenCalled();
    cleanup();
    goodsPage();
    expect(screen.queryByRole('button', { name: 'ورود گروهی از فهرست' })).toBeNull();
  });

  it('is offered on the sheet of a new product, and not while one is edited', () => {
    const onOpenBulkImport = vi.fn();
    const sheet = (product: Parameters<typeof ProductFormModal>[0]['product']) =>
      render(<ProductFormModal open product={product} allProducts={[]} onClose={vi.fn()} onSave={vi.fn(async () => {})} onOpenBulkImport={onOpenBulkImport} />);
    sheet(null);
    fireEvent.click(screen.getByRole('button', { name: /از فهرست وارد کنید/ }));
    expect(onOpenBulkImport).toHaveBeenCalled();
    cleanup();
    sheet({ id: 'p1', name: 'نمک', sku: 'K-1', unit: 'بسته', unitPriceRial: 100_000, costPriceRial: 80_000, stockQty: 0, minStockThreshold: 0 } as never);
    expect(screen.queryByRole('button', { name: /از فهرست وارد کنید/ })).toBeNull();
  });
});
