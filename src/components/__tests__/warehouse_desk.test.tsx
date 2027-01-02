// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { WarehouseDesk } from '../goods/WarehouseDesk.tsx';
import { appSnapshot } from './appTestKit.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const goods = (id: string, name: string, over: Partial<Product> = {}): Product =>
  ({ id, businessId: 'b', sku: `K-${id}`, name, unit: 'کیسه', category: 'برنج', unitPriceRial: 20_000, costPriceRial: 10_000, stockQty: 30, minStockThreshold: 1, ...over }) as Product;

const WH_A = { id: 'wh_a', businessId: 'b', name: 'انبار مرکزی', code: 'A', location: 'جادهٔ قدیم', isDefault: true, createdAt: '' };
const WH_B = { id: 'wh_b', businessId: 'b', name: 'انبار شرق', code: 'B', location: '', isDefault: false, createdAt: '' };

const auth = (over: Record<string, unknown> = {}) => ({
  active: true, businessId: 'biz_1', userId: 'usr_1', isOwnerOrAdmin: true, activeRoles: ['admin'],
  permissions: ['inventory.transfer.create'], scopes: { costPriceAllowed: true }, ...over,
});

const workspaceOf = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    products: [goods('p1', 'برنج طارم'), goods('p2', 'برنج دودی', { stockQty: 7, barcode: '6260001112223' }), goods('p3', 'چای سیاه', { unit: 'بسته', category: 'چای', stockQty: 4 }), goods('srv', 'حمل بار', { kind: 'service', stockQty: 0 })],
    warehouses: [WH_A, WH_B],
    warehouseStock: [
      { productId: 'p1', warehouseId: 'wh_a', qty: 20 },
      { productId: 'p1', warehouseId: 'wh_b', qty: 10 },
      { productId: 'p2', warehouseId: 'wh_a', qty: 7 },
      { productId: 'p3', warehouseId: 'wh_b', qty: 4 },
    ],
    authContext: auth(),
    ...over,
  }) as unknown as WorkspaceSnapshot;

function memory(): Storage {
  const kept = new Map<string, string>();
  return {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
    clear: () => kept.clear(),
  } as Storage;
}

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function open(over: Record<string, unknown> = {}, storage: Storage = memory(), fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ ok: true, moved: 1, referenceId: 'trf_x' })))) {
  vi.stubGlobal('fetch', fetchMock);
  const onSaved = vi.fn().mockResolvedValue(undefined);
  const view = render(<WarehouseDesk workspace={workspaceOf(over)} token="tok" onSaved={onSaved} storage={storage} />);
  return { fetchMock, onSaved, storage, view };
}

const from = () => screen.getByLabelText('از انبار') as HTMLSelectElement;
const to = () => screen.getByLabelText('به انبار') as HTMLSelectElement;
const finder = () => screen.getByRole('searchbox', { name: 'کالایی که می‌رود' }) as HTMLInputElement;
const qty = (name: string) => screen.getByRole('textbox', { name: `تعداد ${name}` }) as HTMLInputElement;
const lineOf = (name: string) => qty(name).closest('[data-transfer-line]') as HTMLElement;
const sendButton = () => screen.getByRole('button', { name: 'ثبت انتقال' }) as HTMLButtonElement;
const side = () => screen.getByRole('region', { name: 'این انتقال' });
/** Types a name and takes the first of what was found, as a person at a keyboard does. */
const add = (typed: string) => {
  fireEvent.change(finder(), { target: { value: typed } });
  fireEvent.keyDown(finder(), { key: 'Enter' });
};
const sent = (fetchMock: { mock: { calls: unknown[][] } }) =>
  fetchMock.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(String((init as RequestInit).body)), key: ((init as RequestInit).headers as Record<string, string>)['Idempotency-Key'] }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the warehouses of the business', () => {
  it('are shown as cards with what each holds; the value only to one who sees costs', () => {
    open();
    const cards = within(screen.getByRole('list', { name: 'انبارها' })).getAllByRole('listitem');
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining('انبار مرکزی'),
      expect.stringContaining('انبار شرق'),
    ]);
    expect(cards[0].textContent).toContain('۲ کالا، ۲۷ واحد');
    expect(cards[0].textContent).toContain('ارزش ۲۷٬۰۰۰ تومان');
    expect(cards[0].textContent).toContain('انبار اصلی');
    expect(cards[0].textContent).toContain('جادهٔ قدیم');
    expect(cards[1].textContent).toContain('۲ کالا، ۱۴ واحد');
    expect(cards[1].textContent).not.toContain('انبار اصلی');
    expect(screen.getByRole('list', { name: 'انبارها' }).textContent).not.toMatch(DOT_BESIDE_DIGIT);
    cleanup();
    open({ authContext: auth({ scopes: { costPriceAllowed: false } }) });
    expect(screen.getByRole('list', { name: 'انبارها' }).textContent).not.toContain('ارزش');
  });

  it('a new warehouse is made on a short sheet whose fields are named', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ warehouse: { id: 'wh_c', name: 'انبار غرب' } })));
    const { onSaved } = open({}, memory(), fetchMock);
    fireEvent.click(screen.getByRole('button', { name: 'انبار تازه' }));
    const sheet = screen.getByRole('dialog', { name: 'انبار تازه' });
    const make = within(sheet).getByRole('button', { name: 'ساخت انبار' }) as HTMLButtonElement;
    fireEvent.click(make);
    expect(within(sheet).getByRole('alert').textContent).toBe('نام انبار را بنویسید.');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(within(sheet).getByLabelText('نام انبار'), { target: { value: ' انبار غرب ' } });
    fireEvent.change(within(sheet).getByLabelText('نشانی یا توضیح (اختیاری)'), { target: { value: 'شهرک صنعتی' } });
    fireEvent.click(make);
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('«انبار غرب» ساخته شد ✓'));
    expect(sent(fetchMock)).toMatchObject([{ url: '/api/warehouses', body: { name: 'انبار غرب', location: 'شهرک صنعتی' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses a name another warehouse has, before anything is sent', () => {
    const { fetchMock } = open();
    fireEvent.click(screen.getByRole('button', { name: 'انبار تازه' }));
    const sheet = screen.getByRole('dialog', { name: 'انبار تازه' });
    fireEvent.change(within(sheet).getByLabelText('نام انبار'), { target: { value: 'انبار شرق' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'ساخت انبار' }));
    expect(within(sheet).getByRole('alert').textContent).toBe('انباری با این نام هست.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('is not offered a new warehouse or a transfer when the server would refuse them', () => {
    open({ authContext: auth({ isOwnerOrAdmin: false, activeRoles: ['sales'], permissions: [] }) });
    expect(screen.queryByRole('button', { name: 'انبار تازه' })).toBeNull();
    expect(screen.queryByRole('searchbox', { name: 'کالایی که می‌رود' })).toBeNull();
    expect(screen.getByRole('list', { name: 'انبارها' })).toBeTruthy();
  });

  it('says plainly that one warehouse has nowhere to send to', () => {
    open({ warehouses: [WH_A], warehouseStock: undefined });
    expect(screen.queryByRole('searchbox', { name: 'کالایی که می‌رود' })).toBeNull();
    expect(screen.getByText('با یک انبار، انتقالی در کار نیست. انبار دوم را با «انبار تازه» بسازید.')).toBeTruthy();
  });
});

describe('a load from one warehouse to another', () => {
  it('starts from the main warehouse with nowhere chosen, nothing in it and nothing to send', () => {
    open();
    expect(from().value).toBe('wh_a');
    expect(to().value).toBe('');
    expect(sendButton().disabled).toBe(true);
    expect(side().textContent).toContain('انبار مقصد را انتخاب کنید.');
  });

  it('finds goods by name, code or barcode and says what the source holds of each', () => {
    open();
    fireEvent.change(finder(), { target: { value: 'برنج' } });
    const found = within(screen.getByRole('listbox', { name: 'کالاهای پیداشده' })).getAllByRole('option');
    expect(found.map((o) => o.textContent).sort()).toEqual(['برنج دودی۷ کیسه در مبدأ', 'برنج طارم۲۰ کیسه در مبدأ']);
    // A service is not goods on a shelf, and what the source does not hold cannot leave it.
    fireEvent.change(finder(), { target: { value: 'حمل' } });
    expect(screen.queryByRole('listbox', { name: 'کالاهای پیداشده' })).toBeNull();
    expect(screen.getByText('کالایی با این نام پیدا نشد.')).toBeTruthy();
    fireEvent.change(finder(), { target: { value: 'چای' } });
    const tea = within(screen.getByRole('listbox', { name: 'کالاهای پیداشده' })).getByRole('option');
    expect(tea.textContent).toContain('در مبدأ نیست');
    expect(tea.getAttribute('aria-disabled')).toBe('true');
    fireEvent.keyDown(finder(), { key: 'Enter' });
    expect(screen.queryByRole('textbox', { name: 'تعداد چای سیاه' })).toBeNull();
    fireEvent.click(tea);
    expect(screen.queryByRole('textbox', { name: 'تعداد چای سیاه' })).toBeNull();
    fireEvent.change(finder(), { target: { value: '6260001112223' } });
    expect(within(screen.getByRole('listbox', { name: 'کالاهای پیداشده' })).getByRole('option').textContent).toContain('برنج دودی');
  });

  it('takes the first of what was found with Enter, puts the cursor on its quantity, and Enter there goes back for the next', () => {
    open();
    add('طارم');
    expect(finder().value).toBe('');
    expect(document.activeElement).toBe(qty('برنج طارم'));
    expect(lineOf('برنج طارم').textContent).toContain('۲۰ کیسه در مبدأ');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    fireEvent.keyDown(qty('برنج طارم'), { key: 'Enter' });
    expect(document.activeElement).toBe(finder());
    // The same goods are not added twice: the cursor goes to the line that is there.
    add('طارم');
    expect(screen.getAllByRole('textbox', { name: /^تعداد / })).toHaveLength(1);
    expect(document.activeElement).toBe(qty('برنج طارم'));
  });

  it('says on the line what is wrong, and does not send until every line can go', () => {
    const { fetchMock } = open();
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    expect(side().textContent).toContain('تعداد ۱ کالا نوشته نشده است.');
    fireEvent.change(qty('برنج طارم'), { target: { value: '21' } });
    expect(lineOf('برنج طارم').textContent).toContain('فقط ۲۰ کیسه در مبدأ هست');
    expect(side().textContent).toContain('۱ کالا بیشتر از موجودی مبدأ است.');
    expect(sendButton().disabled).toBe(true);
    fireEvent.change(qty('برنج طارم'), { target: { value: 'x' } });
    expect(lineOf('برنج طارم').textContent).toContain('عدد درست نیست');
    fireEvent.change(qty('برنج طارم'), { target: { value: '۲۰' } });
    expect(sendButton().disabled).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('adds up what goes, and tells its cost only to one who sees costs', () => {
    open();
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    add('دودی');
    fireEvent.change(qty('برنج دودی'), { target: { value: '2' } });
    expect(side().textContent).toContain('۲ کالا، ۷ واحد');
    expect(side().textContent).toContain('از انبار مرکزی به انبار شرق');
    expect(side().textContent).toContain('ارزش ۷٬۰۰۰ تومان به بهای خرید');
    expect(side().textContent).not.toMatch(DOT_BESIDE_DIGIT);
    cleanup();
    open({ authContext: auth({ scopes: { costPriceAllowed: false } }) });
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    expect(side().textContent).not.toContain('ارزش');
  });

  it('sends the whole load once, says what moved, and starts an empty one', async () => {
    const { fetchMock, onSaved, storage } = open();
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '۵' } });
    add('دودی');
    fireEvent.change(qty('برنج دودی'), { target: { value: '2' } });
    fireEvent.change(within(side()).getByLabelText('شرح (اختیاری)'), { target: { value: 'بار صبح' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('۲ کالا (۷ واحد) از انبار مرکزی به انبار شرق رفت ✓'));
    const [request] = sent(fetchMock);
    expect(request).toMatchObject({
      url: '/api/inventory/transfers',
      body: { fromWarehouseId: 'wh_a', toWarehouseId: 'wh_b', notes: 'بار صبح', lines: [{ productId: 'p1', qty: 5 }, { productId: 'p2', qty: 2 }] },
    });
    expect(request.key).toMatch(/^idem_trf_/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByRole('textbox', { name: /^تعداد / })).toHaveLength(0);
    expect(storage.length).toBe(0);
    // The next load goes the same way unless the person says otherwise.
    expect([from().value, to().value]).toEqual(['wh_a', 'wh_b']);
  });

  it('keeps the load and says what the server said when it is refused', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ error: 'از «برنج طارم» ۳ کیسه در انبار مبدأ هست؛ ۵ کیسه نمی‌تواند برود.' }, 400)));
    const { onSaved } = open({}, memory(), fetchMock);
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    fireEvent.click(sendButton());
    expect((await within(side()).findByRole('alert')).textContent).toContain('۳ کیسه در انبار مبدأ هست');
    expect(qty('برنج طارم').value).toBe('5');
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('sends the same key again after an answer that never came, so nothing moves twice', async () => {
    const fetchMock = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockImplementation(() => Promise.resolve(answer({ ok: true, moved: 1, referenceId: 'trf_x' })));
    const { onSaved } = open({}, memory(), fetchMock);
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    fireEvent.click(sendButton());
    expect((await within(side()).findByRole('alert')).textContent).toContain('جوابی از سرور نیامد');
    fireEvent.click(sendButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const [first, second] = sent(fetchMock);
    expect(second.key).toBe(first.key);
  });

  it('takes a line out, and empties the load only after asking', () => {
    open();
    add('طارم');
    add('دودی');
    fireEvent.click(screen.getByRole('button', { name: 'برداشتن برنج طارم' }));
    expect(screen.getAllByRole('textbox', { name: /^تعداد / })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'خالی کردن فهرست' }));
    expect(screen.getAllByRole('textbox', { name: /^تعداد / })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'بله، خالی کن' }));
    expect(screen.queryAllByRole('textbox', { name: /^تعداد / })).toHaveLength(0);
  });

  it('is still there after the page is closed and opened again', () => {
    const storage = memory();
    open({}, storage);
    fireEvent.change(to(), { target: { value: 'wh_b' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    cleanup();
    open({}, storage);
    expect(qty('برنج طارم').value).toBe('5');
    expect([from().value, to().value]).toEqual(['wh_a', 'wh_b']);
    expect(screen.getByRole('note', { name: 'انتقال نیمه‌کاره' }).textContent).toContain('انتقال نیمه‌کارهٔ شما همین‌جاست');
  });

  it('shows at once what the new source holds when the source changes, and does not send what it lacks', () => {
    open();
    add('دودی');
    fireEvent.change(qty('برنج دودی'), { target: { value: '2' } });
    add('طارم');
    fireEvent.change(qty('برنج طارم'), { target: { value: '5' } });
    fireEvent.change(from(), { target: { value: 'wh_b' } });
    // The east warehouse holds ten of the first and none of the second.
    expect(lineOf('برنج طارم').textContent).toContain('۱۰ کیسه در مبدأ');
    expect(lineOf('برنج دودی').textContent).toContain('در مبدأ نیست');
    expect(sendButton().disabled).toBe(true);
  });

  it('lets a keeper send from the warehouse they work in to any other', () => {
    open({
      warehouses: [WH_B],
      transferTargets: [{ id: 'wh_a', name: 'انبار مرکزی' }, { id: 'wh_b', name: 'انبار شرق' }],
      authContext: auth({ isOwnerOrAdmin: false, activeRoles: ['warehouse'] }),
    });
    expect(from().value).toBe('wh_b');
    expect([...to().options].map((o) => o.textContent)).toEqual(['انتخاب کنید', 'انبار مرکزی']);
    // One warehouse of their own is still a place to send from.
    expect(finder()).toBeTruthy();
  });
});

const movement = (id: string, over: Record<string, unknown>) => ({
  id, businessId: 'b', productId: 'p1', warehouseId: 'wh_a', movementType: 'purchase_receipt', qtyDelta: 1, unitCostRial: 0, createdBy: 'u', createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(), ...over,
});
const stockList = () => screen.getByRole('region', { name: 'موجودی انبار' });
const stockRowsShown = () => [...stockList().querySelectorAll('[data-stock-row]')] as HTMLElement[];
const moveList = () => screen.getByRole('region', { name: 'گردش انبار' });
const moveRowsShown = () => [...moveList().querySelectorAll('[data-move-row]')] as HTMLElement[];
const card = (name: RegExp) => within(screen.getByRole('list', { name: 'انبارها' })).getByRole('button', { name });

describe('what the warehouses hold, as a list and not a table', () => {
  it('lists the goods of every warehouse by name, with where each is', () => {
    open();
    expect(within(stockList()).getByRole('heading').textContent).toBe('موجودی همهٔ انبارها');
    expect(stockRowsShown().map((r) => r.textContent)).toEqual([
      'برنج دودیانبار مرکزی ۷۷ کیسه',
      'برنج طارمانبار مرکزی ۲۰، انبار شرق ۱۰۳۰ کیسه',
      'چای سیاهانبار شرق ۴۴ بسته',
    ]);
    expect(stockList().querySelector('table')).toBeNull();
    expect(stockList().textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('shows one warehouse when its card is pressed, and all of them again on a second press', () => {
    open();
    expect(card(/انبار شرق/).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(card(/انبار شرق/));
    expect(card(/انبار شرق/).getAttribute('aria-pressed')).toBe('true');
    expect(within(stockList()).getByRole('heading').textContent).toBe('موجودی انبار شرق');
    expect(stockRowsShown().map((r) => r.textContent)).toEqual(['برنج طارم۱۰ کیسه', 'چای سیاه۴ بسته']);
    fireEvent.click(card(/انبار شرق/));
    expect(stockRowsShown()).toHaveLength(3);
  });

  it('finds goods by a few letters, also those nobody holds', () => {
    open({ products: [goods('p1', 'برنج طارم'), goods('p9', 'عدس قرمز', { stockQty: 0 })], warehouseStock: [{ productId: 'p1', warehouseId: 'wh_a', qty: 20 }] });
    expect(stockRowsShown()).toHaveLength(1);
    expect(stockList().textContent).toContain('۱ کالا موجودی ندارد.');
    const finderOfStock = within(stockList()).getByRole('searchbox', { name: 'پیدا کردن کالا در موجودی' });
    fireEvent.change(finderOfStock, { target: { value: 'عدس' } });
    expect(stockRowsShown().map((r) => r.textContent)).toEqual(['عدس قرمزناموجود']);
    fireEvent.change(finderOfStock, { target: { value: 'zzz' } });
    expect(stockList().textContent).toContain('کالایی با این نام پیدا نشد.');
  });

  it('draws forty goods at a time and the rest on asking', () => {
    const many = Array.from({ length: 90 }, (_, i) => goods(`g${i}`, `کالای ${String(i).padStart(3, '0')}`));
    open({ products: many, warehouseStock: many.map((p) => ({ productId: p.id, warehouseId: 'wh_a', qty: 3 })) });
    expect(stockRowsShown()).toHaveLength(40);
    fireEvent.click(within(stockList()).getByRole('button', { name: '۴۰ کالای دیگر' }));
    expect(stockRowsShown()).toHaveLength(80);
    fireEvent.click(within(stockList()).getByRole('button', { name: '۱۰ کالای دیگر' }));
    expect(stockRowsShown()).toHaveLength(90);
  });
});

describe('the movements of stock, in plain words', () => {
  const moves = [
    movement('m1', { movementType: 'sale_deduction', qtyDelta: -2, notes: 'فاکتور S-12' }),
    movement('m2', { movementType: 'transfer_in', qtyDelta: 5, warehouseId: 'wh_b', referenceId: 'trf_1' }),
    movement('m3', { movementType: 'transfer_out', qtyDelta: -5, warehouseId: 'wh_a', referenceId: 'trf_1' }),
    movement('m4', { movementType: 'purchase_receipt', qtyDelta: 10, warehouseId: 'wh_b', productId: 'p3' }),
    movement('m5', { movementType: 'stocktake', qtyDelta: -1, notes: 'انبارگردانی دوره‌ای (از 8 به 7)', productId: 'p2' }),
  ];

  it('says what happened, where and how much, with a transfer told once', () => {
    open({ inventoryMovements: moves });
    expect(moveRowsShown().map((r) => r.textContent)).toEqual([
      'برنج طارمفروش، انبار مرکزی، فاکتور S-12، ۳ ساعت پیش−۲ کیسه',
      'برنج طارمانتقال، از انبار مرکزی به انبار شرق، ۳ ساعت پیش۵ کیسه',
      'چای سیاهخرید، انبار شرق، ۳ ساعت پیش+۱۰ بسته',
      'برنج دودیانبارگردانی، انبار مرکزی، انبارگردانی دوره‌ای (از ۸ به ۷)، ۳ ساعت پیش−۱ کیسه',
    ]);
    expect(moveList().textContent).not.toMatch(/[A-Za-z]{4,}/);
    expect(moveList().textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('narrows to one kind with a press, and to one warehouse with its card', () => {
    open({ inventoryMovements: moves });
    const kinds = within(moveList()).getByRole('group', { name: 'نوع گردش' });
    expect(within(kinds).getAllByRole('button').map((b) => b.textContent)).toEqual(['همه', 'ورود', 'خروج', 'انتقال', 'شمارش و اصلاح']);
    fireEvent.click(within(kinds).getByRole('button', { name: 'انتقال' }));
    expect(moveRowsShown()).toHaveLength(1);
    expect(within(kinds).getByRole('button', { name: 'انتقال' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(kinds).getByRole('button', { name: 'خروج' }));
    expect(moveRowsShown().map((r) => r.textContent)).toEqual(['برنج طارمفروش، انبار مرکزی، فاکتور S-12، ۳ ساعت پیش−۲ کیسه']);
    fireEvent.click(within(kinds).getByRole('button', { name: 'همه' }));
    fireEvent.click(card(/انبار شرق/));
    expect(moveRowsShown()).toHaveLength(2);
    fireEvent.click(within(kinds).getByRole('button', { name: 'شمارش و اصلاح' }));
    expect(moveList().textContent).toContain('گردشی با این نشانه نیست.');
  });

  it('says so when nothing has moved yet, and when only the newest are here', () => {
    open({ inventoryMovements: [] });
    expect(moveList().textContent).toContain('هنوز گردشی ثبت نشده است.');
    cleanup();
    open({ inventoryMovements: Array.from({ length: 250 }, (_, i) => movement(`m${i}`, { qtyDelta: i + 1 })) });
    expect(moveRowsShown()).toHaveLength(40);
    expect(moveList().textContent).toContain('فقط ۲۵۰ گردش تازه‌تر اینجاست.');
    fireEvent.click(within(moveList()).getByRole('button', { name: '۴۰ گردش دیگر' }));
    expect(moveRowsShown()).toHaveLength(80);
  });
});
