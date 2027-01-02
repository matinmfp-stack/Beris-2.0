// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../../engine/jalali.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';

const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
function open(tab: string | RegExp = 'سری ساخت و انقضا', form = 'ثبت بچ', over: object = {}) {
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

describe('STK-26, STK-27: the warehouses tab holds the desk for a load between warehouses', () => {
  it('sends several goods as one load from the page of goods and warehouse', async () => {
    sent.length = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') sent.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ ok: true, moved: 1, referenceId: 'trf_x' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }));
    const product = (id: string) => ({ id, businessId: 'b', sku: id, name: `کالای ${id}`, unit: 'بسته', unitPriceRial: 1000, costPriceRial: 500, stockQty: 30, minStockThreshold: 1, kind: 'goods' });
    const workspace = {
      business: { settings: { enabledModules: [] } },
      products: [product('p1'), product('p2')],
      warehouses: [{ id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true }, { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '' }],
      warehouseStock: [{ productId: 'p2', warehouseId: 'wh_a', qty: 20 }], inventoryMovements: [], batches: [], invoices: [], parties: [], contracts: [], stocktakes: [], transfers: [],
    } as unknown as WorkspaceSnapshot;
    const props = { workspace, token: 't', searchQuery: '', onRefreshWorkspace: async () => {} } as unknown as ComponentProps<typeof WarehouseAndMedicalView>;
    render(<WarehouseAndMedicalView {...props} />);
    fireEvent.click(screen.getByRole('button', { name: /انبارها/ }));
    // The old form that moved one product a time is gone.
    expect(screen.queryByRole('form', { name: 'انتقال موجودی بین انبارها' })).toBeNull();
    fireEvent.change(screen.getByLabelText('به انبار'), { target: { value: 'wh_b' } });
    const finder = screen.getByRole('searchbox', { name: 'کالایی که می‌رود' });
    fireEvent.change(finder, { target: { value: 'p2' } });
    fireEvent.keyDown(finder, { key: 'Enter' });
    fireEvent.change(screen.getByRole('textbox', { name: 'تعداد کالای p2' }), { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'ثبت انتقال' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: '/api/inventory/transfers', body: { fromWarehouseId: 'wh_a', toWarehouseId: 'wh_b', lines: [{ productId: 'p2', qty: 4 }] } });
    expect(await screen.findByText('۱ کالا (۴ واحد) از انبار اصلی به انبار دوم رفت ✓')).toBeTruthy();
  });
});
