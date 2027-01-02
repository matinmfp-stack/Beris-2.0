// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Party, Product, UserAccount } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { PartyFormModal } from '../PartyFormModal.tsx';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';

beforeAll(() => {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('PartyFormModal keeps typed input across prop identity changes', () => {
  it('does not reset the form when `users` is re-created while open', () => {
    const noop = vi.fn();
    const usersA: UserAccount[] = [];
    const { rerender } = render(<PartyFormModal open party={null} users={usersA} onClose={noop} onSave={vi.fn()} />);
    const input = screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'درمانگاه نمونه' } });
    expect(input.value).toBe('درمانگاه نمونه');

    rerender(<PartyFormModal open party={null} users={[]} onClose={noop} onSave={vi.fn()} />);
    expect((screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement).value).toBe('درمانگاه نمونه');
  });

  it('does not reset when the edited party is refetched as a new object with the same id', () => {
    const party = { id: 'p1', businessId: 'b', name: 'الف', type: 'customer', phone: '', creditLimitRial: 0, createdAt: '2026-01-01' } as Party;
    const { rerender } = render(<PartyFormModal open party={party} users={[]} onClose={vi.fn()} onSave={vi.fn()} />);
    const input = screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement;
    fireEvent.change(input, { target: { value: 'ب ویرایش‌شده' } });
    rerender(<PartyFormModal open party={{ ...party }} users={[]} onClose={vi.fn()} onSave={vi.fn()} />);
    expect((screen.getByPlaceholderText(/مثلاً بیمارستان میلاد/) as HTMLInputElement).value).toBe('ب ویرایش‌شده');
  });
});

describe('WarehouseAndMedicalView stocktake (STK-01, STK-02)', () => {
  const item = (id: string, stockQty: number) =>
    ({ id, businessId: 'b', sku: id, name: `کالای ${id}`, unit: 'عدد', unitPriceRial: 1000, costPriceRial: 500, stockQty, minStockThreshold: 1 }) as Product;
  const WH_A = { id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true };
  const WH_B = { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '', isDefault: false };

  const open = (over: Record<string, unknown> = {}, toCount = true) => {
    const workspace = {
      business: { settings: { enabledModules: [] } },
      products: [item('p1', 30), item('p2', 7)],
      warehouses: [WH_A, WH_B],
      warehouseStock: [
        { productId: 'p1', warehouseId: 'wh_a', qty: 20 },
        { productId: 'p1', warehouseId: 'wh_b', qty: 10 },
        { productId: 'p2', warehouseId: 'wh_a', qty: 7 },
      ],
      inventoryMovements: [],
      batches: [],
      invoices: [],
      parties: [],
      contracts: [],
      ...over,
    } as unknown as WorkspaceSnapshot;
    const fetchMock = vi.fn().mockImplementation(() =>
      Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    );
    vi.stubGlobal('fetch', fetchMock);
    const ui = (ws: WorkspaceSnapshot) => (
      <I18nContext.Provider value={buildI18nValue('fa')}>
        <WarehouseAndMedicalView
          workspace={ws}
          token="tok"
          searchQuery=""
          onOrderRestock={vi.fn()}
          onAdjustStock={vi.fn()}
          onAddProduct={vi.fn()}
          onEditProduct={vi.fn()}
          onGenerateLowStockDraft={vi.fn()}
          onSaveSupplierLink={vi.fn()}
          onDeleteSupplierLink={vi.fn()}
          onRefreshWorkspace={vi.fn().mockResolvedValue(undefined)}
        />
      </I18nContext.Provider>
    );
    const view = render(ui(workspace));
    if (toCount) fireEvent.click(screen.getByText('انبارگردانی'));
    return { fetchMock, update: (ws: Record<string, unknown>) => view.rerender(ui({ ...workspace, ...ws } as WorkspaceSnapshot)) };
  };
  const box = (name: string) => screen.getByRole('textbox', { name: `تعداد شمرده‌شدهٔ کالای ${name}` }) as HTMLInputElement;
  const rowOf = (name: string) => box(name).closest('[data-count-row]')!.textContent!;
  const review = () => screen.getByRole('button', { name: 'بازبینی و ثبت شمارش' }) as HTMLButtonElement;
  const post = () => {
    fireEvent.click(review());
    fireEvent.click(within(screen.getByRole('dialog', { name: /^ثبت شمارش/ })).getByRole('button', { name: 'ثبت شمارش' }));
  };

  it('opens empty and has nothing to send until something is counted', () => {
    const { fetchMock } = open();
    expect(box('p1').value).toBe('');
    expect(review().disabled).toBe(true);
    fireEvent.keyDown(box('p1'), { key: 'Enter' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends only the counted rows of the chosen warehouse, each with its time, and an idempotency key', async () => {
    const { fetchMock } = open();
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    expect(rowOf('p1')).toContain('۱۰');
    fireEvent.change(box('p1'), { target: { value: '۹' } });
    post();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/inventory/stocktake');
    const body = JSON.parse(String(init.body));
    expect(body.warehouseId).toBe('wh_b');
    expect(body.counts).toEqual([{ productId: 'p1', countedQty: 9, countedAt: expect.any(String) }]);
    expect(Date.parse(body.sentAt)).toBeGreaterThanOrEqual(Date.parse(body.counts[0].countedAt));
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
  });

  it('keeps the difference found when counting while stock moves on', () => {
    const { update } = open();
    fireEvent.change(box('p1'), { target: { value: '20' } });
    expect(rowOf('p1')).toContain('درست است');
    update({ products: [item('p1', 26), item('p2', 7)], warehouseStock: [{ productId: 'p1', warehouseId: 'wh_a', qty: 16 }, { productId: 'p2', warehouseId: 'wh_a', qty: 7 }] });
    expect(rowOf('p1')).toContain('درست است');
  });

  it('shows a person of one warehouse the stock of that warehouse, not of the business', () => {
    open({ warehouses: [WH_B], warehouseStock: [{ productId: 'p1', warehouseId: 'wh_b', qty: 10 }] });
    expect(rowOf('p1')).toContain('۱۰');
    expect(rowOf('p1')).not.toContain('۳۰');
  });

  it('does not change what was typed: a part of a unit is refused, an emptied box is not a count', () => {
    open();
    fireEvent.change(box('p1'), { target: { value: '12.5' } });
    expect(box('p1').value).toBe('12.5');
    expect(rowOf('p1')).toContain('عدد درست نیست');
    expect(review().disabled).toBe(true);
    fireEvent.change(box('p1'), { target: { value: '' } });
    expect(review().disabled).toBe(true);
    fireEvent.change(box('p1'), { target: { value: '0' } });
    expect(rowOf('p1')).toContain('۲۰');
    expect(review().disabled).toBe(false);
  });

  it('keeps each warehouse its own counts', () => {
    open();
    fireEvent.change(box('p1'), { target: { value: '19' } });
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    expect(box('p1').value).toBe('');
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_a' } });
    expect(box('p1').value).toBe('19');
  });

  it('keeps what was counted when another tab of the page is looked at', () => {
    open({ authContext: { active: true, businessId: 'b', userId: 'u', permissions: ['inventory.adjustment.create'], scopes: { costPriceAllowed: false } } });
    fireEvent.change(box('p1'), { target: { value: '19' } });
    fireEvent.click(screen.getByText('انبارها و انتقال'));
    fireEvent.click(screen.getByText('انبارگردانی'));
    expect(box('p1').value).toBe('19');
  });

  it('is not offered to a person the server would refuse', () => {
    cleanup();
    open({ authContext: { active: true, businessId: 'b', userId: 'u', permissions: ['inventory.stock.read'], scopes: { costPriceAllowed: false } } }, false);
    expect(screen.queryByText('انبارگردانی')).toBeNull();
  });
});
