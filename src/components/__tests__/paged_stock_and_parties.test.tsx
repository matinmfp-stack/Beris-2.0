// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CheckRecord, Party, Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildI18nValue, I18nContext } from '../../i18n/index.tsx';
import { ChecksView } from '../ChecksView.tsx';
import { PartiesView } from '../PartiesView.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { SharedAccountantView } from '../SharedAccountantView.tsx';
import { WarehouseAndMedicalView } from '../WarehouseAndMedicalView.tsx';
import { appSnapshot } from './appTestKit.tsx';

/** `docs/design-tokens.md`, section 14: thousands of items still open on one screenful. */
const many = <T,>(count: number, make: (n: number) => T): T[] => Array.from({ length: count }, (_, index) => make(index + 1));

const product = (n: number) =>
  ({
    id: `prd_${n}`, businessId: 'b', sku: `S${n}`, name: `کالا ${n}`, unit: 'عدد', category: 'عمومی',
    unitPriceRial: 1000, costPriceRial: 500, stockQty: 30, minStockThreshold: 1,
  }) as Product;
const party = (n: number) =>
  ({ id: `pty_${n}`, businessId: 'b', name: `مشتری ${n}`, type: 'customer', phone: `0912${n}`, creditLimitRial: 0, createdAt: '2026-01-01' }) as Party;

const stockWorkspace = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    enabledModules: ['medical_supplies'],
    products: many(3000, product),
    warehouses: [
      { id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true },
      { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '', isDefault: false },
    ],
    contracts: [],
    ...over,
  }) as unknown as WorkspaceSnapshot;

const next = (scope: HTMLElement = document.body) => fireEvent.click(within(scope).getAllByRole('button', { name: 'بعدی' })[0]);

function renderWarehouse(workspace: WorkspaceSnapshot) {
  return render(
    <I18nContext.Provider value={buildI18nValue('fa')}>
      <WarehouseAndMedicalView
        workspace={workspace}
        token="t"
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
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('The product catalogue with thousands of items', () => {
  const renderCatalog = (products: Product[]) =>
    render(
      <ProductCatalogView
        workspace={stockWorkspace({ products })}
        searchQuery=""
        onOrderRestock={vi.fn()}
        onAdjustStock={vi.fn()}
        onAddProduct={vi.fn()}
        onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn()}
        onSaveSupplierLink={vi.fn()}
        onDeleteSupplierLink={vi.fn()}
      />
    );
  const names = () => screen.getAllByRole('button', { name: /^کالا \d+$/ }).map((el) => el.textContent);

  it('draws forty rows, forty more when asked, and keeps its place while one item is open', () => {
    renderCatalog(many(3000, product));
    expect(names()).toHaveLength(40);
    expect(screen.queryByText(/نمایش بیشتر/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '۴۰ کالای دیگر' }));
    expect(names()).toHaveLength(80);

    fireEvent.click(screen.getByRole('button', { name: names()[50]! }));
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست کالاها' }));
    expect(names()).toHaveLength(80);
  });

  it('reaches every invoice and movement of one item', () => {
    const line = { productId: 'p1', qty: 1, unit: 'عدد', unitPriceRial: 10, netRial: 10 };
    const workspace = stockWorkspace({
      products: [{ ...product(1), id: 'p1' }],
      invoices: many(20, (n) => ({ id: `i${n}`, number: `F-${n}`, type: 'sale', status: 'confirmed', partyName: 'x', issueDateIso: '2026-05-01', remainingCreditRial: 0, lines: [line] })),
      inventoryMovements: many(20, (n) => ({ id: `m${n}`, productId: 'p1', warehouseId: 'w1', qtyDelta: n, movementType: 'sale', notes: `گردش ${n}`, createdAtIso: '2026-05-01T00:00:00Z' })),
    });
    render(
      <ProductCatalogView
        workspace={workspace} searchQuery="" onOrderRestock={vi.fn()} onAdjustStock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn()} onSaveSupplierLink={vi.fn()} onDeleteSupplierLink={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: product(1).name }));
    for (const rows of [/F-\d+$/, /^گردش \d+$/]) {
      expect(screen.getAllByText(rows)).toHaveLength(6);
      const pager = rows.source.startsWith('F') ? 0 : 1;
      for (let page = 1; page < 4; page++) fireEvent.click(screen.getAllByRole('button', { name: 'بعدی' })[pager]);
      expect(screen.getAllByText(rows)).toHaveLength(2);
    }
  });

  it('starts again from the top for what a search finds', () => {
    renderCatalog(many(3000, product));
    fireEvent.click(screen.getByRole('button', { name: '۴۰ کالای دیگر' }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'جست‌وجو در کالاها' }), { target: { value: 'کالا 299' } });
    expect(names()[0]).toBe('کالا 299');
    // 299 itself, 2990 to 2999, and 1299 and 2299, which hold the number too.
    expect(names()).toHaveLength(13);
  });

  it('counts the goods that ran low on the button that shows them, instead of naming them', () => {
    renderCatalog(many(400, (n) => ({ ...product(n), stockQty: 0 })));
    fireEvent.click(screen.getByRole('button', { name: 'کم‌موجود (۴۰۰)' }));
    expect(screen.getByRole('status').textContent).toBe('۴۰۰ کالا به نقطهٔ سفارش رسیده است.');
  });

  it('offers many categories as one menu instead of a wall of buttons', () => {
    renderCatalog(many(40, (n) => ({ ...product(n), category: `دسته ${n}` })));
    const menu = screen.getByRole('combobox', { name: 'دسته‌بندی کالا' });
    fireEvent.change(menu, { target: { value: 'دسته 7' } });
    expect(names()).toEqual(['کالا 7']);
  });
});

describe('The warehouse tabs with thousands of items', () => {
  it('draws the stock count forty goods at a time, finds an item by name, and sends everything that was counted', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    vi.stubGlobal('fetch', fetchMock);
    renderWarehouse(stockWorkspace());
    fireEvent.click(screen.getByRole('button', { name: 'انبارگردانی' }));
    const boxes = () => screen.getAllByRole('textbox', { name: /^تعداد شمرده‌شدهٔ/ }) as HTMLInputElement[];

    expect(boxes()).toHaveLength(40);
    fireEvent.change(boxes()[0], { target: { value: '5' } });
    fireEvent.click(screen.getByRole('button', { name: '۴۰ کالای دیگر' }));
    expect(boxes()).toHaveLength(80);
    expect(boxes()[0].value).toBe('5');

    fireEvent.change(screen.getByRole('searchbox', { name: 'پیدا کردن کالا' }), { target: { value: 'کالا 2999' } });
    expect(boxes()).toHaveLength(1);
    fireEvent.change(boxes()[0], { target: { value: '30' } });
    // What was counted before the search is still told from here.
    expect(screen.getByRole('status', { name: 'پیشرفت شمارش' }).textContent).toContain('۲ از ۳٬۰۰۰ کالا شمرده شد');

    fireEvent.click(screen.getByRole('button', { name: 'بازبینی و ثبت شمارش' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: /^ثبت شمارش/ })).getByRole('button', { name: 'ثبت شمارش' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls[0][1] as RequestInit).body as string);
    const sent = body.counts.map((c: { productId: string; countedQty: number }) => [c.productId, c.countedQty]);
    expect(sent).toHaveLength(2);
    expect(sent).toContainEqual(['prd_2999', 30]);
  });

  it('draws the stock of the warehouses and the movements under it forty rows at a time', () => {
    renderWarehouse(
      stockWorkspace({
        products: many(50, product),
        warehouseStock: many(50, (n) => ({ productId: `prd_${n}`, warehouseId: 'wh_a', qty: 30 })),
        inventoryMovements: many(60, (n) => ({
          id: `m${n}`, productId: 'prd_1', warehouseId: 'wh_a', movementType: 'purchase_receipt', qtyDelta: n, notes: `گردش ${n}`, createdAt: '2027-01-01T08:00:00.000Z',
        })),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'انبارها و انتقال' }));
    const stock = within(screen.getByRole('region', { name: 'موجودی انبار' }));
    const stockRows = () => screen.getByRole('region', { name: 'موجودی انبار' }).querySelectorAll('[data-stock-row]');
    expect(stockRows()).toHaveLength(40);
    fireEvent.click(stock.getByRole('button', { name: '۱۰ کالای دیگر' }));
    expect(stockRows()).toHaveLength(50);

    const moves = within(screen.getByRole('region', { name: 'گردش انبار' }));
    const moveRows = () => screen.getByRole('region', { name: 'گردش انبار' }).querySelectorAll('[data-move-row]');
    expect(moveRows()).toHaveLength(40);
    fireEvent.click(moves.getByRole('button', { name: '۲۰ گردش دیگر' }));
    expect(moveRows()).toHaveLength(60);
    expect(moveRows()[59].textContent).toContain('گردش ۶۰');
  });

  it('pages batches and contracts', () => {
    renderWarehouse(
      stockWorkspace({
        products: many(30, product),
        batches: many(30, (n) => ({
          id: `b${n}`, productId: 'prd_1', warehouseId: 'wh_a', lotNumber: `LOT-${n}`, expiryDateIso: '2027-05-01', qtyOnHand: 1, recallStatus: 'active',
        })),
        contracts: many(20, (n) => ({ id: `c${n}`, partyName: 'مشتری', title: `قرارداد ${n}`, discountBps: 500, paymentTermsDays: 30 })),
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'سری ساخت و انقضا' }));
    expect(screen.getAllByText(/^LOT-\d+$/)).toHaveLength(12);
    next();
    expect(screen.getByText('LOT-13')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'قراردادها' }));
    expect(screen.getAllByText(/^قرارداد \d+$/)).toHaveLength(8);

  });

  const whole = { active: true, businessId: 'b', userId: 'u', isOwnerOrAdmin: true, activeRoles: ['admin'], permissions: [], scopes: { costPriceAllowed: true } };
  const keeper = { active: true, businessId: 'b', userId: 'k', isOwnerOrAdmin: false, activeRoles: ['warehouse'], permissions: [], scopes: { costPriceAllowed: false } };
  const oneSale = [{ id: 'f1', number: 'F-1', type: 'sale', status: 'confirmed', partyId: 'c', partyName: 'مشتری', issueDateIso: '2027-01-01', grandTotalRial: 10, lines: [{ productId: 'prd_1', description: 'کالا 1', qty: 1, unitPriceRial: 10, netRial: 10 }] }];

  it('tells which goods sell and which sit, ten at a time, under a tab with a plain name', () => {
    renderWarehouse(stockWorkspace({ products: many(30, product), invoices: oneSale, authContext: whole }));
    expect(screen.queryByRole('button', { name: /ABC/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'پرفروش و کم‌فروش' }));
    const asleep = screen.getByRole('region', { name: 'در انبار مانده و فروش نرفته' });
    expect(asleep.querySelectorAll('[data-insight-row]')).toHaveLength(10);
    fireEvent.click(within(asleep).getByRole('button', { name: '۱۰ کالای دیگر' }));
    expect(asleep.querySelectorAll('[data-insight-row]')).toHaveLength(20);
    expect(document.querySelector('table')).toBeNull();
  });

  it('keeps that tab from one who does not see all the sales: what it says would not be true', () => {
    renderWarehouse(stockWorkspace({ products: many(30, product), invoices: [], authContext: keeper }));
    expect(screen.queryByRole('button', { name: 'پرفروش و کم‌فروش' })).toBeNull();
    cleanup();
    renderWarehouse(stockWorkspace({ products: many(30, product), invoices: oneSale, authContext: { ...keeper, activeRoles: ['accountant'] } }));
    expect(screen.getByRole('button', { name: 'پرفروش و کم‌فروش' })).toBeTruthy();
    cleanup();
    renderWarehouse(stockWorkspace({ products: many(30, product), invoices: oneSale }));
    expect(screen.queryByRole('button', { name: 'پرفروش و کم‌فروش' })).toBeNull();
  });
});

describe('Parties, cheques and the accountant link', () => {
  const partiesProps = {
    checks: [], journalEntries: [], messages: [], searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(),
    onEditParty: vi.fn(), onOpenSettlement: vi.fn(), onSendMessage: vi.fn(),
  };
  const partyRows = () => screen.queryAllByRole('button', { name: /^مشتری \d+/ });

  it('lists forty parties, shows the one asked for however far down it stands, and pages its invoices', () => {
    const invoices = many(20, (n) => ({
      id: `i${n}`, number: `F-${n}`, type: 'sale', status: 'confirmed', partyId: 'pty_300', partyName: 'مشتری 300', lines: [],
      issueDateIso: '2026-05-01', dueDateIso: '2026-05-01', grandTotalRial: 10, paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 10,
    }));
    const props = { ...partiesProps, invoices } as unknown as Parameters<typeof PartiesView>[0];
    const { rerender } = render(<PartiesView {...props} parties={many(900, party)} />);
    expect(partyRows()).toHaveLength(40);
    expect(screen.queryByRole('button', { name: 'بعدی' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '۴۰ مشتری دیگر' }));
    expect(partyRows()).toHaveLength(80);

    // Somebody asked for from elsewhere is shown on a page of their own.
    rerender(<PartiesView {...props} parties={many(900, party)} initialSelectedPartyId="pty_300" />);
    expect(screen.getByRole('heading', { level: 2, name: 'مشتری 300' })).toBeTruthy();
    // Their documents stand on the page at once, eight at a time.
    expect(document.querySelectorAll('[data-doc]')).toHaveLength(8);
    next();
    expect(document.querySelectorAll('[data-doc]')).toHaveLength(8);

    // Behind it the list is drawn down to them, and the hand is on their row.
    fireEvent.click(screen.getByRole('button', { name: 'بازگشت به فهرست' }));
    expect(document.activeElement?.textContent).toBe('مشتری 300');
  });

  it('lists eight cheques and starts again at the first page for another filter', () => {
    const checks = many(200, (n) => ({
      id: `c${n}`, partyId: 'p', partyName: `چک‌دهنده ${n}`, direction: n % 2 ? 'receivable' : 'payable', status: 'cleared',
      serialNumber: String(n), sayadId: '1', bankName: 'ملت', amountRial: 10, dueDateIso: '2027-01-01',
    })) as unknown as CheckRecord[];
    render(
      <ChecksView checks={checks} parties={[]} searchQuery="" onSelectCheck={vi.fn()} onChangeStatus={vi.fn()} onSendReminder={vi.fn()} onOpenNewCheck={vi.fn()} onScanCheckPhoto={vi.fn()} />
    );
    expect(screen.getAllByText(/^چک‌دهنده \d+$/)).toHaveLength(8);
    next();
    expect(screen.getByText('چک‌دهنده 9')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^پرداختی|پرداختنی/ }));
    expect(screen.getByText('چک‌دهنده 2')).toBeTruthy();

    // The due-date strip inside the details is a list of the same cheques.
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    const strip = screen.getByText('خط زمانی سررسیدهای پیش‌رو').closest('section') as HTMLElement;
    expect(within(strip).getAllByText(/^چک‌دهنده \d+$/)).toHaveLength(6);
  });

  it('shows the outside accountant four entries at a time but prints every entry', async () => {
    const line = { accountCode: '1010', accountName: 'صندوق', debitRial: 10, creditRial: 0 };
    vi.stubGlobal('fetch', vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          business: { name: 'نمونه' }, businessName: 'نمونه', label: 'حسابدار', expiresAt: '2027-01-01', generatedAt: '2026-05-01',
          pnlSummary: { netSalesRial: 0, operatingProfitRial: 0 },
          balanceSheetSummary: { totalAssetsRial: 0, balanced: true },
          trialBalance: [],
          journals: many(70, (n) => ({ id: `j${n}`, description: `سند ${n}`, dateIso: '2026-05-01', lines: [line] })),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    ));
    render(<SharedAccountantView shareToken="s" onExitToApp={vi.fn()} />);
    await waitFor(() => expect(screen.getAllByText(/^سند \d+$/)).toHaveLength(4));
    next();
    expect(screen.getByText('سند 5')).toBeTruthy();

    act(() => void window.dispatchEvent(new Event('beforeprint')));
    expect(screen.getAllByText(/^سند \d+$/)).toHaveLength(70);
    act(() => void window.dispatchEvent(new Event('afterprint')));
    expect(screen.getAllByText(/^سند \d+$/)).toHaveLength(4);
  });
});
