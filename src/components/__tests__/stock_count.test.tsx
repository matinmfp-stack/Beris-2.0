// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { StockCount } from '../goods/StockCount.tsx';
import { appSnapshot } from './appTestKit.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const goods = (id: string, over: Partial<Product> = {}): Product =>
  ({ id, businessId: 'b', sku: `K-${id}`, name: `کالای ${id}`, unit: 'عدد', category: 'خشکبار', unitPriceRial: 10_000, costPriceRial: 5_000, stockQty: 30, minStockThreshold: 1, ...over }) as Product;

const WH_A = { id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true };
const WH_B = { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '', isDefault: false };

const auth = (cost: boolean, userId = 'usr_1') => ({
  active: true, businessId: 'biz_1', userId, permissions: ['inventory.adjustment.create'], scopes: { costPriceAllowed: cost },
});

const workspaceOf = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    products: [goods('p1'), goods('p2', { stockQty: 7, category: 'نوشیدنی', barcode: '6260001112223' }), goods('srv', { kind: 'service', name: 'حمل بار', stockQty: 0 })],
    warehouses: [WH_A, WH_B],
    warehouseStock: [
      { productId: 'p1', warehouseId: 'wh_a', qty: 20 },
      { productId: 'p1', warehouseId: 'wh_b', qty: 10 },
      { productId: 'p2', warehouseId: 'wh_a', qty: 7 },
    ],
    authContext: auth(true),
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

function open(over: Record<string, unknown> = {}, storage: Storage = memory(), fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ ok: true })))) {
  vi.stubGlobal('fetch', fetchMock);
  const onPosted = vi.fn().mockResolvedValue(undefined);
  const ui = (ws: WorkspaceSnapshot) => <StockCount workspace={ws} token="tok" onPosted={onPosted} storage={storage} />;
  const workspace = workspaceOf(over);
  const view = render(ui(workspace));
  return { fetchMock, onPosted, storage, view, update: (more: Record<string, unknown>) => view.rerender(ui({ ...workspace, ...more } as WorkspaceSnapshot)) };
}

const box = (name: string) => screen.getByRole('textbox', { name: `تعداد شمرده‌شدهٔ ${name}` }) as HTMLInputElement;
const rowOf = (name: string) => box(name).closest('[data-count-row]') as HTMLElement;
const same = (name: string) => within(rowOf(name)).getByRole('button', { name: `همین تعداد درست است: ${name}` });
const toReview = () => screen.getByRole('button', { name: 'بازبینی و ثبت شمارش' }) as HTMLButtonElement;
const sheet = () => screen.getByRole('dialog', { name: /^ثبت شمارش/ });

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the stock count as a desk', () => {
  it('opens with the goods of the warehouse under their groups, nothing counted and nothing to post', () => {
    open();
    expect(box('کالای p1').value).toBe('');
    expect(rowOf('کالای p1').textContent).toContain('در برنامه ۲۰ عدد');
    expect(screen.queryByText('حمل بار')).toBeNull();
    expect(screen.getByRole('heading', { name: /خشکبار/ })).toBeTruthy();
    expect(screen.getByRole('status', { name: 'پیشرفت شمارش' }).textContent).toContain('۰ از ۲ کالا شمرده شد');
    expect(toReview().disabled).toBe(true);
  });

  it('counts a row as the figure of the program with one press, and says what a typed figure found', () => {
    open();
    fireEvent.click(same('کالای p2'));
    expect(box('کالای p2').value).toBe('۷');
    expect(rowOf('کالای p2').textContent).toContain('درست است');
    fireEvent.change(box('کالای p1'), { target: { value: '17' } });
    expect(rowOf('کالای p1').textContent).toContain('۳ عدد کم');
    expect(screen.getByRole('status', { name: 'پیشرفت شمارش' }).textContent).toContain('۲ از ۲ کالا شمرده شد');
    expect(screen.getByRole('status', { name: 'پیشرفت شمارش' }).textContent).toContain('۱ مغایرت');
    expect(toReview().disabled).toBe(false);
    expect(document.body.textContent).not.toMatch(DOT_BESIDE_DIGIT);
  });

  it('goes to the next row on Enter and posts nothing', () => {
    const { fetchMock } = open();
    box('کالای p1').focus();
    fireEvent.change(box('کالای p1'), { target: { value: '20' } });
    fireEvent.keyDown(box('کالای p1'), { key: 'Enter' });
    expect(document.activeElement).toBe(box('کالای p2'));
    fireEvent.keyDown(box('کالای p2'), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(box('کالای p1'));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('finds a product by its barcode and puts the cursor on its count', () => {
    open();
    const search = screen.getByRole('searchbox', { name: 'پیدا کردن کالا' });
    fireEvent.change(search, { target: { value: '6260001112223' } });
    expect(screen.queryByRole('textbox', { name: 'تعداد شمرده‌شدهٔ کالای p1' })).toBeNull();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(document.activeElement).toBe(box('کالای p2'));
  });

  it('cuts the list down to what is left and to what differs', () => {
    open();
    fireEvent.change(box('کالای p1'), { target: { value: '17' } });
    const chips = within(screen.getByRole('group', { name: 'صافی شمارش' }));
    fireEvent.click(chips.getByRole('button', { name: /^شمرده‌نشده/ }));
    expect(screen.queryByRole('textbox', { name: 'تعداد شمرده‌شدهٔ کالای p1' })).toBeNull();
    expect(box('کالای p2')).toBeTruthy();
    fireEvent.click(chips.getByRole('button', { name: /^مغایرت/ }));
    expect(box('کالای p1').value).toBe('17');
    expect(screen.queryByRole('textbox', { name: 'تعداد شمرده‌شدهٔ کالای p2' })).toBeNull();
  });

  it('refuses a part of a unit without changing what was typed, and an emptied box is not a count', () => {
    open();
    fireEvent.change(box('کالای p1'), { target: { value: '12.5' } });
    expect(box('کالای p1').value).toBe('12.5');
    expect(rowOf('کالای p1').textContent).toContain('عدد درست نیست');
    expect(toReview().disabled).toBe(true);
    expect(screen.getByRole('status', { name: 'پیشرفت شمارش' }).textContent).toContain('عدد ۱ ردیف درست نیست');
    fireEvent.change(box('کالای p1'), { target: { value: '' } });
    expect(toReview().disabled).toBe(true);
    fireEvent.change(box('کالای p1'), { target: { value: '0' } });
    expect(rowOf('کالای p1').textContent).toContain('۲۰ عدد کم');
    expect(toReview().disabled).toBe(false);
  });

  it('keeps the difference found when counting while stock moves on', () => {
    const { update } = open();
    fireEvent.change(box('کالای p1'), { target: { value: '20' } });
    expect(rowOf('کالای p1').textContent).toContain('درست است');
    update({ warehouseStock: [{ productId: 'p1', warehouseId: 'wh_a', qty: 16 }, { productId: 'p2', warehouseId: 'wh_a', qty: 7 }] });
    expect(rowOf('کالای p1').textContent).toContain('درست است');
    expect(rowOf('کالای p1').textContent).toContain('در برنامه ۲۰ عدد');
  });
});

describe('posting a count', () => {
  it('shows what will change before anything is posted, then sends only the counted rows of that warehouse', async () => {
    const { fetchMock, onPosted } = open();
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    expect(rowOf('کالای p1').textContent).toContain('در برنامه ۱۰ عدد');
    fireEvent.change(box('کالای p1'), { target: { value: '۹' } });
    fireEvent.click(same('کالای p2'));
    fireEvent.click(toReview());
    expect(fetchMock).not.toHaveBeenCalled();

    const dialog = within(sheet());
    expect(sheet().textContent).toContain('انبار دوم');
    expect(sheet().textContent).toContain('۲ کالا شمرده شده است');
    expect(sheet().textContent).toContain('موجودی ۱ کالا اصلاح می‌شود');
    expect(sheet().textContent).toContain('در برنامه ۱۰، شمرده ۹');
    expect(sheet().textContent).toContain('۱ عدد کم');
    fireEvent.change(dialog.getByLabelText('شرح (اختیاری)'), { target: { value: 'شمارش پایان ماه' } });
    fireEvent.click(dialog.getByRole('button', { name: 'ثبت شمارش' }));

    await waitFor(() => expect(onPosted).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/inventory/stocktake');
    const body = JSON.parse(String(init.body));
    expect(body.warehouseId).toBe('wh_b');
    expect(body.notes).toBe('شمارش پایان ماه');
    expect(body.counts).toEqual([
      { productId: 'p1', countedQty: 9, countedAt: expect.any(String) },
      { productId: 'p2', countedQty: 0, countedAt: expect.any(String) },
    ]);
    expect(Date.parse(body.sentAt)).toBeGreaterThanOrEqual(Date.parse(body.counts[0].countedAt));
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBeTruthy();
    expect(onPosted.mock.calls[0][0]).toBe('شمارش ۲ کالا ثبت شد و موجودی ۱ کالا اصلاح شد ✓');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(box('کالای p1').value).toBe('');
  });

  it('says so when nothing differed', async () => {
    const { onPosted } = open();
    fireEvent.click(same('کالای p1'));
    fireEvent.click(toReview());
    expect(sheet().textContent).toContain('مغایرتی پیدا نشد');
    fireEvent.click(within(sheet()).getByRole('button', { name: 'ثبت شمارش' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith('شمارش ۱ کالا ثبت شد؛ مغایرتی نبود ✓'));
  });

  it('says the refusal of the server where it was pressed and keeps the count', async () => {
    const refuse = vi.fn().mockImplementation(() => Promise.resolve(answer({ error: 'ارزش این اصلاح از سقف شما بیشتر است.' }, 403)));
    const { onPosted } = open({}, memory(), refuse);
    fireEvent.change(box('کالای p1'), { target: { value: '2' } });
    fireEvent.click(toReview());
    fireEvent.click(within(sheet()).getByRole('button', { name: 'ثبت شمارش' }));
    expect((await within(sheet()).findByRole('alert')).textContent).toContain('ارزش این اصلاح از سقف شما بیشتر است.');
    expect(onPosted).not.toHaveBeenCalled();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'برگشت' }));
    expect(box('کالای p1').value).toBe('2');
  });

  it('tells the worth of what is short only to a person who is shown costs', () => {
    open();
    fireEvent.change(box('کالای p1'), { target: { value: '17' } });
    fireEvent.click(toReview());
    expect(sheet().textContent).toContain('ارزش کسری ۱٬۵۰۰ تومان');
    cleanup();
    open({ authContext: auth(false) });
    fireEvent.change(box('کالای p1'), { target: { value: '17' } });
    fireEvent.click(toReview());
    expect(sheet().textContent).not.toContain('ارزش');
  });
});

describe('a count that is left and come back to', () => {
  it('is there again after the page is gone, with its age, each warehouse its own', () => {
    const storage = memory();
    open({}, storage);
    fireEvent.change(box('کالای p1'), { target: { value: '19' } });
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    expect(box('کالای p1').value).toBe('');
    fireEvent.change(box('کالای p1'), { target: { value: '8' } });
    cleanup();

    open({}, storage);
    expect(box('کالای p1').value).toBe('19');
    expect(screen.getByRole('note', { name: 'شمارش نیمه‌کاره' }).textContent).toContain('۱ کالا');
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    expect(box('کالای p1').value).toBe('8');
  });

  it('is nobody else\'s on the same device', () => {
    const storage = memory();
    open({}, storage);
    fireEvent.change(box('کالای p1'), { target: { value: '19' } });
    cleanup();
    open({ authContext: auth(true, 'usr_2') }, storage);
    expect(box('کالای p1').value).toBe('');
    expect(screen.queryByRole('note', { name: 'شمارش نیمه‌کاره' })).toBeNull();
  });

  it('is thrown away only after asking', () => {
    const storage = memory();
    open({}, storage);
    fireEvent.change(box('کالای p1'), { target: { value: '19' } });
    cleanup();
    open({}, storage);
    fireEvent.click(screen.getByRole('button', { name: 'دور ریختن این شمارش' }));
    expect(box('کالای p1').value).toBe('19');
    fireEvent.click(screen.getByRole('button', { name: 'بله، دور بریز' }));
    expect(box('کالای p1').value).toBe('');
    cleanup();
    open({}, storage);
    expect(box('کالای p1').value).toBe('');
  });

  it('sends a count whose answer was lost under the same key, so the stock is not corrected twice', async () => {
    const storage = memory();
    const lost = vi.fn().mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    open({}, storage, lost);
    fireEvent.change(box('کالای p1'), { target: { value: '19' } });
    fireEvent.click(toReview());
    fireEvent.click(within(sheet()).getByRole('button', { name: 'ثبت شمارش' }));
    expect((await within(sheet()).findByRole('alert')).textContent).toContain('روی همین دستگاه مانده است');
    const firstKey = ((lost.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>)['Idempotency-Key'];
    cleanup();

    const { fetchMock, onPosted } = open({}, storage);
    fireEvent.click(toReview());
    fireEvent.click(within(sheet()).getByRole('button', { name: 'ثبت شمارش' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalled());
    const secondKey = ((fetchMock.mock.calls[0] as [string, RequestInit])[1].headers as Record<string, string>)['Idempotency-Key'];
    expect(secondKey).toBe(firstKey);
  });
});
