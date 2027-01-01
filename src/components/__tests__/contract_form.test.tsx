// @vitest-environment jsdom
// FIN-14: a contract gives a discount on every later sale; its customer, its discount and its days are written, never assumed.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';

const sent: Array<Record<string, unknown>> = [];
function open(contracts: object[] = []) {
  sent.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push(JSON.parse(String(init.body)));
    return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  const workspace = {
    business: { settings: { enabledModules: ['medical_supplies'] } }, products: [], warehouses: [], warehouseStock: [], inventoryMovements: [], batches: [], invoices: [], contracts, stocktakes: [], transfers: [],
    parties: [{ id: 'sup', name: 'پخش نمونه', type: 'supplier' }, { id: 'c1', name: 'بیمارستان یک', type: 'customer' }, { id: 'c2', name: 'بیمارستان دو', type: 'both' }],
  } as unknown as WorkspaceSnapshot;
  render(<WarehouseAndMedicalView {...({ workspace, token: 't', searchQuery: '', onRefreshWorkspace: async () => {} } as unknown as ComponentProps<typeof WarehouseAndMedicalView>)} />);
  fireEvent.click(screen.getByRole('button', { name: /قراردادها/ }));
  return within(screen.getByRole('form', { name: 'ثبت قرارداد' }));
}
const set = (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('starts empty and says what is missing', () => {
  const form = open();
  expect(['مشتری', 'عنوان قرارداد', 'تخفیف (درصد)', 'مهلت تسویه (روز)'].map((l) => (form.getByLabelText(l) as HTMLInputElement).value)).toEqual(['', '', '', '']);
  const save = form.getByRole('button', { name: 'ثبت قرارداد' });
  fireEvent.click(save);
  expect(form.getByRole('alert').textContent).toContain('مشتری');
  set(form.getByLabelText('مشتری'), 'c2');
  set(form.getByLabelText('عنوان قرارداد'), 'قرارداد سالانه');
  fireEvent.click(save);
  expect(form.getByRole('alert').textContent).toContain('تخفیف');
  set(form.getByLabelText('تخفیف (درصد)'), '60');
  set(form.getByLabelText('مهلت تسویه (روز)'), '0');
  fireEvent.click(save);
  expect(form.getByRole('alert').textContent).toContain('۵۰ درصد');
  expect(sent).toEqual([]);
});

it('offers those who buy, and sends what was written, also no days at all', async () => {
  const form = open();
  expect(within(form.getByLabelText('مشتری')).queryByText('پخش نمونه')).toBeNull();
  set(form.getByLabelText('مشتری'), 'c2');
  set(form.getByLabelText('عنوان قرارداد'), 'قرارداد سالانه');
  set(form.getByLabelText('تخفیف (درصد)'), '7.5');
  set(form.getByLabelText('مهلت تسویه (روز)'), '0');
  fireEvent.click(form.getByRole('button', { name: 'ثبت قرارداد' }));
  await waitFor(() => expect(sent).toHaveLength(1));
  expect(sent[0]).toMatchObject({ partyId: 'c2', title: 'قرارداد سالانه', discountBps: 750, paymentTermsDays: 0 });
  await waitFor(() => expect((form.getByLabelText('مشتری') as HTMLSelectElement).value).toBe(''));
  // Half a percent is money on every sale: what is said is what was written.
  expect(screen.getByText(/در فروش‌های بعدی پیشنهاد می‌شود/).textContent).toContain('۷٫۵٪');
});

it('shows the discount of a saved contract to the half percent', () => {
  open([{ id: 'x', partyName: 'بیمارستان دو', title: 'سالانه', discountBps: 750, paymentTermsDays: 0 }, { id: 'y', partyName: 'بیمارستان یک', title: 'گرد', discountBps: 500, paymentTermsDays: 30 }]);
  expect(screen.getByText(/۷٫۵٪/)).toBeTruthy();
  expect(screen.getByText(/^۵٪/)).toBeTruthy();
});
