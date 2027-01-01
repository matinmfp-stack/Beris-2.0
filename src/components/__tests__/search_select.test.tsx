// @vitest-environment jsdom
// DSN-42, SAL-19: among 800 customers and 3,000 goods a person types a part of the name; nothing is ever chosen for them.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Party, Product, WarehouseStockRow } from '../../engine/types.ts';
import { SearchSelect, type SelectOption } from '../forms/SearchSelect.tsx';
import { QuickActionModal } from '../ModalsAndPanels.tsx';

const context = vi.hoisted(() => ({ warehouses: [] as Array<{ id: string; name: string; isDefault?: boolean }>, authContext: undefined }));
vi.mock('../../contexts/WorkspaceContext.tsx', () => ({ useWorkspaceContext: () => context }));
afterEach(cleanup);

const MANY: SelectOption[] = [
  ...Array.from({ length: 200 }, (_, i) => ({ id: `p${i}`, name: `فروشگاه نمونه ${i}` })),
  { id: 'a', name: 'کلینیک پارسیان', hint: '021-88', keywords: '02188' },
  { id: 'b', name: 'داروخانه کلینیک یاس' },
];
const onPick = vi.fn();
function Form({ options = MANY, value = '' }: { options?: SelectOption[]; value?: string }) {
  const [id, setId] = useState(value);
  return (
    <form onSubmit={(e) => { e.preventDefault(); onPick('submit'); }}>
      <SearchSelect ariaLabel="طرف‌حساب" options={options} value={id} placeholder="انتخاب کنید…" onChange={(next) => { onPick(next); setId(next); }} />
      <button type="submit">ثبت</button>
    </form>
  );
}
const field = () => screen.getByRole('combobox', { name: 'طرف‌حساب' }) as HTMLInputElement;
const type = (value: string) => { field().focus(); fireEvent.change(field(), { target: { value } }); };
const shown = () => screen.queryAllByRole('option').map((o) => o.querySelector('span')?.textContent);
const key = (k: string) => fireEvent.keyDown(field(), { key: k });

describe('a long list', () => {
  it('is not drawn until it is needed, and then only its first part', () => {
    render(<Form />);
    expect(field().value).toBe('');
    expect(shown()).toEqual([]);
    fireEvent.click(field());
    expect(shown()).toHaveLength(50);
    expect(screen.getByText(/۱۵۲ مورد دیگر/)).toBeTruthy();
  });

  it('finds by any part, in Arabic letters, by phone, and puts the names that begin so first', () => {
    render(<Form />);
    type('كلينيك');
    expect(shown()).toEqual(['کلینیک پارسیان', 'داروخانه کلینیک یاس']);
    type('یاس کلینیک');
    expect(shown()).toEqual(['داروخانه کلینیک یاس']);
    type('۰۲۱۸۸');
    expect(shown()).toEqual(['کلینیک پارسیان']);
    type('هیچ‌کس');
    expect(shown()).toEqual([]);
    expect(screen.getByText('چیزی با این نام پیدا نشد.')).toBeTruthy();
  });

  it('is used with the keyboard: arrows, Enter picks and does not send the form, Escape closes only the list', () => {
    onPick.mockClear();
    const outside = vi.fn();
    window.addEventListener('keydown', outside);
    render(<Form />);
    type('کلینیک');
    key('ArrowDown');
    expect(field().getAttribute('aria-activedescendant')).toBe(screen.getAllByRole('option')[1].id);
    expect(fireEvent.keyDown(field(), { key: 'Enter' })).toBe(false);
    expect(onPick.mock.calls).toEqual([['b']]);
    expect(field().value).toBe('داروخانه کلینیک یاس');
    expect(shown()).toEqual([]);
    type('پار');
    outside.mockClear();
    key('Escape');
    expect(outside).not.toHaveBeenCalled();
    expect(field().value).toBe('داروخانه کلینیک یاس');
    expect(onPick).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', outside);
  });

  it('is used with the mouse', () => {
    onPick.mockClear();
    render(<Form />);
    type('پارس');
    fireEvent.pointerDown(screen.getByRole('option'));
    fireEvent.click(screen.getByRole('option'));
    expect(onPick.mock.calls).toEqual([['a']]);
    expect(field().value).toBe('کلینیک پارسیان');
  });

  it('never guesses: text that was not picked goes, and the field says so', () => {
    onPick.mockClear();
    render(<Form />);
    type('پارس');
    fireEvent.blur(field());
    expect(onPick).not.toHaveBeenCalled();
    expect(field().value).toBe('');
    expect(screen.getByRole('status').textContent).toBe('«پارس» از فهرست انتخاب نشد.');
    type('کلینیک  پارسيان');
    fireEvent.blur(field());
    expect(onPick.mock.calls).toEqual([['a']]);
    expect(screen.queryByText(/انتخاب نشد/)).toBeNull();
  });

  it('leaves a full name that two share to the person', () => {
    onPick.mockClear();
    render(<Form options={[...MANY, { id: 'a2', name: 'کلینیک پارسیان', hint: '026-11' }]} />);
    type('کلینیک پارسیان');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['کلینیک پارسیان021-88', 'کلینیک پارسیان026-11']);
    fireEvent.blur(field());
    expect(onPick).not.toHaveBeenCalled();
  });
});

it('a short list stays the ordinary one of the browser, in its groups', () => {
  onPick.mockClear();
  render(<Form options={[{ id: 'a', name: 'یک', group: 'مشتریان' }, { id: 'b', name: 'دو', group: 'تأمین‌کنندگان' }]} />);
  const select = field() as unknown as HTMLSelectElement;
  expect(select.tagName).toBe('SELECT');
  expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['مشتریان', 'تأمین‌کنندگان']);
  fireEvent.change(select, { target: { value: 'b' } });
  expect(onPick.mock.calls).toEqual([['b']]);
});

describe('the sale form of a large business', () => {
  const parties = [{ id: 'sup', name: 'پخش نمونه', type: 'supplier' }, ...Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, name: `مشتری ${i}`, type: 'customer' }))] as Party[];
  const products = Array.from({ length: 300 }, (_, i) => ({ id: `g${i}`, name: `کالای ${i}`, sku: `K-${i}`, unit: 'بسته', unitPriceRial: 10_000 + i * 10, costPriceRial: 1, stockQty: i })) as unknown as Product[];
  const open = (modalType: 'sale' | 'purchase', warehouseStock?: WarehouseStockRow[]) => render(
    <QuickActionModal modalType={modalType} parties={parties} products={products} warehouseStock={warehouseStock} onClose={vi.fn()} onSubmitInvoice={vi.fn()} onSubmitCheck={vi.fn()} onSubmitExpense={vi.fn()} onSubmitParty={vi.fn()} onSubmitSettlement={vi.fn()} />
  );
  it('offers customers before suppliers in a sale, and the other way round in a purchase', () => {
    for (const [modalType, first] of [['sale', 'مشتری ۰'], ['purchase', 'پخش نمونه']] as const) {
      open(modalType);
      fireEvent.click(screen.getByRole('combobox', { name: 'طرف‌حساب' }));
      expect(shown()[0]?.replace('0', '۰')).toBe(first);
      cleanup();
    }
  });
  it('says what is in stock beside the quantity, and when more is asked for', () => {
    open('sale');
    const row = screen.getByRole('combobox', { name: 'کالای ردیف ۱' });
    fireEvent.change(row, { target: { value: 'K-37' } });
    fireEvent.click(within(screen.getByRole('listbox')).getByRole('option'));
    expect(screen.getByText('موجودی: ۳۷ بسته')).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^تعداد/), { target: { value: '38' } });
    expect(screen.getByText('موجودی: ۳۷ بسته؛ کمتر از تعداد این ردیف است.')).toBeTruthy();
  });
  it('counts the goods of the chosen warehouse only', () => {
    context.warehouses = [{ id: 'w1', name: 'مرکزی', isDefault: true }, { id: 'w2', name: 'شعبه' }];
    try {
      open('sale', [{ productId: 'g37', warehouseId: 'w1', qty: 30 }, { productId: 'g37', warehouseId: 'w2', qty: 7 }]);
      const row = screen.getByRole('combobox', { name: 'کالای ردیف ۱' });
      fireEvent.change(row, { target: { value: 'K-37' } });
      fireEvent.click(within(screen.getByRole('listbox')).getByRole('option', { name: /موجودی ۳۰ بسته/ }));
      expect(screen.getByText('موجودی این انبار: ۳۰ بسته')).toBeTruthy();
      fireEvent.change(screen.getByLabelText('انبار'), { target: { value: 'w2' } });
      expect(screen.getByText('موجودی این انبار: ۷ بسته')).toBeTruthy();
    } finally {
      context.warehouses = [];
    }
  });
  it('finds the goods, shows what is in stock, and takes their price', () => {
    open('sale');
    const row = screen.getByRole('combobox', { name: 'کالای ردیف ۱' });
    fireEvent.change(row, { target: { value: 'K-37' } });
    const option = within(screen.getByRole('listbox')).getByRole('option');
    expect(option.textContent).toBe('کالای 37موجودی ۳۷ بسته');
    fireEvent.click(option);
    expect((screen.getByLabelText(/^فی واحد/) as HTMLInputElement).value).toBe('۱٬۰۳۷');
  });
});
