// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../../engine/jalali.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';

const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
function open(tab: string | RegExp = 'بچ و FEFO', form = 'ثبت بچ', over: object = {}) {
  sent.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ batch: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  const product = (id: string, kind = 'goods') => ({ id, businessId: 'b', sku: id, name: `کالای ${id}`, unit: 'بسته', unitPriceRial: 1000, costPriceRial: 500, stockQty: 30, minStockThreshold: 1, kind });
  const workspace = {
    business: { settings: { enabledModules: ['medical_supplies'] } },
    products: [product('p1'), product('p2'), product('s1', 'service')],
    warehouses: [{ id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true }, { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '' }],
    warehouseStock: [{ productId: 'p2', warehouseId: 'wh_a', qty: 20 }], inventoryMovements: [], batches: [], invoices: [], parties: [], contracts: [], stocktakes: [], transfers: [], ...over,
  } as unknown as WorkspaceSnapshot;
  const props = { workspace, token: 't', searchQuery: '', onRefreshWorkspace: async () => {} } as unknown as ComponentProps<typeof WarehouseAndMedicalView>;
  render(<WarehouseAndMedicalView {...props} />);
  fireEvent.click(screen.getByRole('button', { name: tab }));
  return within(screen.getByRole('form', { name: form }));
}
const set = (el: HTMLElement, value: string) => { fireEvent.change(el, { target: { value } }); fireEvent.blur(el); };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('STK-35: the form for a new lot', () => {
  it('starts with no goods, no expiry and no quantity chosen for the person, and offers no services', () => {
    const form = open();
    const values = ['کالا', 'شماره لات', 'تاریخ انقضا', 'تعداد'].map((label) => (form.getByLabelText(label) as HTMLInputElement).value);
    expect(values).toEqual(['', '', '', '']);
    expect(within(form.getByLabelText('کالا')).queryByText('کالای s1')).toBeNull();
  });

  it('says what is missing and sends nothing', () => {
    const form = open();
    set(form.getByLabelText('کالا'), 'p2');
    set(form.getByLabelText('انبار'), 'wh_a');
    set(form.getByLabelText('شماره لات'), 'LOT-7');
    fireEvent.click(form.getByRole('button', { name: 'ثبت بچ' }));
    expect(form.getByRole('alert').textContent).toContain('تاریخ انقضا');
    expect(sent).toEqual([]);
  });

  it('sends what was typed, and is empty again for the next lot', async () => {
    const form = open();
    set(form.getByLabelText('کالا'), 'p2');
    set(form.getByLabelText('انبار'), 'wh_b');
    set(form.getByLabelText('شماره لات'), ' LOT-7 ');
    set(form.getByLabelText('تاریخ انقضا'), '۱۴۰۷/۰۱/۳۱');
    set(form.getByLabelText('تعداد'), '۱۲');
    fireEvent.click(form.getByRole('button', { name: 'ثبت بچ' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: '/api/inventory/batches', body: { productId: 'p2', warehouseId: 'wh_b', lotNumber: 'LOT-7', expiryDateIso: '2028-04-19', qty: 12, existingStock: false } });
    await waitFor(() => expect((form.getByLabelText('تعداد') as HTMLInputElement).value).toBe(''));
    expect((form.getByLabelText('تاریخ انقضا') as HTMLInputElement).value).toBe('');
  });

  it('does not receive goods that are out of date, but lets their lot be written when they are already in stock', async () => {
    const form = open();
    set(form.getByLabelText('کالا'), 'p1');
    set(form.getByLabelText('انبار'), 'wh_a');
    set(form.getByLabelText('شماره لات'), 'LOT-8');
    set(form.getByLabelText('تاریخ انقضا'), jalaliDateLabel(addDaysIso(todayIsoDate(), -1)));
    set(form.getByLabelText('تعداد'), '3');
    fireEvent.click(form.getByRole('button', { name: 'ثبت بچ' }));
    expect(form.getByRole('alert').textContent).toContain('گذشته است');
    expect(sent).toEqual([]);
    fireEvent.click(form.getByRole('checkbox'));
    fireEvent.click(form.getByRole('button', { name: 'ثبت بچ' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ existingStock: true, qty: 3 });
  });
});

describe('STK-27: moving goods between warehouses', () => {
  const openTransfer = () => open(/انبارها/, 'انتقال موجودی بین انبارها');

  it('moves nothing until goods, both warehouses and a quantity are chosen', () => {
    const form = openTransfer();
    for (const label of ['کالا', 'از انبار', 'به انبار', 'تعداد']) expect((form.getByLabelText(label) as HTMLInputElement).value).toBe('');
    fireEvent.click(form.getByRole('button', { name: 'ثبت انتقال' }));
    expect(form.getByRole('alert').textContent).toContain('کالا');
    set(form.getByLabelText('کالا'), 'p2');
    set(form.getByLabelText('از انبار'), 'wh_a');
    set(form.getByLabelText('به انبار'), 'wh_a');
    fireEvent.click(form.getByRole('button', { name: 'ثبت انتقال' }));
    expect(form.getByRole('alert').textContent).toContain('یکی است');
    expect(sent).toEqual([]);
  });

  it('shows what the warehouse holds, sends what was chosen and says what moved', async () => {
    const form = openTransfer();
    set(form.getByLabelText('کالا'), 'p2');
    set(form.getByLabelText('از انبار'), 'wh_a');
    expect(form.getByRole('status').textContent).toContain('۲۰ بسته');
    set(form.getByLabelText('به انبار'), 'wh_b');
    set(form.getByLabelText('تعداد'), '4');
    fireEvent.click(form.getByRole('button', { name: 'ثبت انتقال' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: '/api/inventory/transfer', body: { productId: 'p2', fromWarehouseId: 'wh_a', toWarehouseId: 'wh_b', qty: 4 } });
    expect(await screen.findByText('۴ بسته «کالای p2» از انبار اصلی به انبار دوم رفت.')).toBeTruthy();
  });
});

describe('STK-26: the keeper of one warehouse sends goods to another', () => {
  it('offers every warehouse as the destination, only their own as the source', async () => {
    const form = open(/انبارها/, 'انتقال موجودی بین انبارها', {
      warehouses: [{ id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true }],
      transferTargets: [{ id: 'wh_a', name: 'انبار اصلی' }, { id: 'wh_b', name: 'انبار دوم' }],
    });
    const options = (label: string) => within(form.getByLabelText(label)).getAllByRole('option').map((o) => o.textContent);
    expect(options('از انبار')).toEqual(['انبار اصلی']);
    expect(options('به انبار')).toContain('انبار دوم');
    set(form.getByLabelText('کالا'), 'p2');
    set(form.getByLabelText('به انبار'), 'wh_b');
    set(form.getByLabelText('تعداد'), '5');
    fireEvent.click(form.getByRole('button', { name: 'ثبت انتقال' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ fromWarehouseId: 'wh_a', toWarehouseId: 'wh_b', qty: 5 });
  });
});
