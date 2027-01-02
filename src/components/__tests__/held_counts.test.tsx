// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HeldStockCount, Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { StockCount } from '../goods/StockCount.tsx';
import { appSnapshot } from './appTestKit.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const goods = (id: string, over: Partial<Product> = {}): Product =>
  ({ id, businessId: 'b', sku: `K-${id}`, name: `کالای ${id}`, unit: 'عدد', category: 'خشکبار', unitPriceRial: 10_000, costPriceRial: 5_000, stockQty: 30, minStockThreshold: 1, ...over }) as Product;

const WH_A = { id: 'wh_a', businessId: 'b', name: 'انبار اصلی', code: 'A', location: '', isDefault: true };
const WH_B = { id: 'wh_b', businessId: 'b', name: 'انبار دوم', code: 'B', location: '', isDefault: false };

const held = (over: Partial<HeldStockCount> = {}): HeldStockCount => ({
  id: 'scr_1', warehouseId: 'wh_b', warehouseName: 'انبار دوم', countedBy: 'usr_k', countedByName: 'رضا انباردار', notes: 'انبارگردانی دوره‌ای',
  createdAt: new Date(Date.now() - 5 * 60_000).toISOString(), status: 'waiting', mine: false, mayDecide: true,
  rows: [
    { productId: 'p1', name: 'کالای p1', unit: 'عدد', bookQty: 10, countedQty: 7, countedAt: '2027-01-02T08:00:00.000Z' },
    { productId: 'p2', name: 'کالای p2', unit: 'عدد', bookQty: 7, countedQty: 7, countedAt: '2027-01-02T08:01:00.000Z' },
  ],
  ...over,
});

const workspaceOf = (over: Record<string, unknown> = {}) =>
  appSnapshot({
    products: [goods('p1'), goods('p2', { stockQty: 7 })],
    warehouses: [WH_A, WH_B],
    warehouseStock: [
      { productId: 'p1', warehouseId: 'wh_a', qty: 20 },
      { productId: 'p1', warehouseId: 'wh_b', qty: 10 },
      { productId: 'p2', warehouseId: 'wh_a', qty: 7 },
    ],
    authContext: { active: true, businessId: 'biz_1', userId: 'usr_1', permissions: ['inventory.adjustment.create'], scopes: { costPriceAllowed: true } },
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

function open(over: Record<string, unknown> = {}, fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ ok: true }))), storage: Storage = memory()) {
  vi.stubGlobal('fetch', fetchMock);
  const onPosted = vi.fn().mockResolvedValue(undefined);
  render(<StockCount workspace={workspaceOf(over)} token="tok" onPosted={onPosted} storage={storage} />);
  return { fetchMock, onPosted, storage };
}

const callsTo = (fetchMock: { mock: { calls: unknown[][] } }) => fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(String((init as RequestInit).body ?? '{}'))]);
const box = (name: string) => screen.getByRole('textbox', { name: `تعداد شمرده‌شدهٔ ${name}` }) as HTMLInputElement;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a count the server kept for the owner', () => {
  it('is told as sent, not as posted, and leaves the desk', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ ok: true, held: true, request: held({ mine: true, mayDecide: false }), updatedItems: [] }, 202)));
    const { onPosted, storage } = open({}, fetchMock);
    fireEvent.change(box('کالای p1'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'بازبینی و ثبت شمارش' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: /^ثبت شمارش/ })).getByRole('button', { name: 'ثبت شمارش' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalled());
    expect(onPosted.mock.calls[0][0]).toBe('شمارش برای تأیید مالک فرستاده شد؛ تا تأیید او موجودی همان می‌ماند.');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(box('کالای p1').value).toBe('');
    expect(storage.length).toBe(0);
  });
});

describe('after a count leaves the desk', () => {
  it('the page goes back to its top, where the note about the count is', async () => {
    const toTop = vi.fn();
    Element.prototype.scrollIntoView = toTop;
    try {
      const { onPosted } = open();
      fireEvent.change(box('کالای p1'), { target: { value: '2' } });
      fireEvent.click(screen.getByRole('button', { name: 'بازبینی و ثبت شمارش' }));
      expect(toTop).not.toHaveBeenCalled();
      fireEvent.click(within(screen.getByRole('dialog', { name: /^ثبت شمارش/ })).getByRole('button', { name: 'ثبت شمارش' }));
      await waitFor(() => expect(onPosted).toHaveBeenCalled());
      expect(toTop).toHaveBeenCalledTimes(1);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});

describe('for the one who counted', () => {
  const mine = (over: Partial<HeldStockCount> = {}) => held({ mine: true, mayDecide: false, countedBy: 'usr_1', ...over });

  it('a count that waits says so, why, and that the stock has not moved', () => {
    open({ stockCounts: [mine()] });
    const note = screen.getByRole('note', { name: 'شمارش منتظر تأیید' });
    expect(note.textContent).toContain('شمارش انبار دوم (۲ کالا، ۱ مغایرت) منتظر تأیید مالک است.');
    expect(note.textContent).toContain('تا تأیید، موجودی همان می‌ماند');
    expect(note.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(screen.queryByRole('region', { name: 'شمارش‌های منتظر تأیید شما' })).toBeNull();
  });

  it('takes a waiting count back to the desk: its rows are there again and the server is told', async () => {
    const { fetchMock, onPosted } = open({ stockCounts: [mine()] });
    fireEvent.click(within(screen.getByRole('note', { name: 'شمارش منتظر تأیید' })).getByRole('button', { name: 'پس گرفتن' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith('شمارش پس گرفته شد و روی میز شماست ✓'));
    expect(callsTo(fetchMock)).toEqual([['/api/inventory/stock-counts/scr_1/withdraw', {}]]);
    // The desk shows the warehouse of that count with what was counted.
    expect((screen.getByLabelText('انبار شمارش‌شده') as HTMLSelectElement).value).toBe('wh_b');
    expect(box('کالای p1').value).toBe('۷');
    expect(box('کالای p1').closest('[data-count-row]')!.textContent).toContain('۳ عدد کم');
    expect(box('کالای p2').value).toBe('۷');
  });

  it('a count that came back shows who sent it back and their words', () => {
    open({ stockCounts: [mine({ status: 'sent_back', returnNote: 'قفسهٔ سه را دوباره بشمار', returnedByName: 'مینا مالک' })] });
    const note = screen.getByRole('note', { name: 'شمارش برگشته' });
    expect(note.textContent).toContain('مینا مالک شمارش انبار دوم را برگرداند: «قفسهٔ سه را دوباره بشمار»');
    expect(within(note).getByRole('button', { name: 'ادامه از همین شمارش' })).toBeTruthy();
  });

  it('says only that it came back when no word came with it', () => {
    open({ stockCounts: [mine({ status: 'sent_back', returnNote: '', returnedByName: 'مینا مالک' })] });
    expect(screen.getByRole('note', { name: 'شمارش برگشته' }).textContent).toContain('مینا مالک شمارش انبار دوم را برگرداند.');
  });

  it('goes on from a count that came back', async () => {
    const { fetchMock } = open({ stockCounts: [mine({ status: 'sent_back', returnNote: 'دوباره', returnedByName: 'مینا مالک' })] });
    fireEvent.click(screen.getByRole('button', { name: 'ادامه از همین شمارش' }));
    await waitFor(() => expect(callsTo(fetchMock)).toEqual([['/api/inventory/stock-counts/scr_1/withdraw', {}]]));
    expect(box('کالای p1').value).toBe('۷');
  });

  it('puts a count that came back aside only after asking, and brings nothing to the desk', async () => {
    const { fetchMock, onPosted } = open({ stockCounts: [mine({ status: 'sent_back', returnNote: '', returnedByName: 'مینا مالک' })] });
    fireEvent.click(screen.getByRole('button', { name: 'کنار گذاشتن' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'بله، کنار بگذار' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith('شمارش کنار گذاشته شد.'));
    expect(callsTo(fetchMock)).toEqual([['/api/inventory/stock-counts/scr_1/withdraw', {}]]);
    expect(box('کالای p1').value).toBe('');
  });

  it('keeps what is already on the desk when a count comes back to it', async () => {
    open({ stockCounts: [mine()] });
    fireEvent.change(screen.getByLabelText('انبار شمارش‌شده'), { target: { value: 'wh_b' } });
    fireEvent.change(box('کالای p1'), { target: { value: '9' } });
    fireEvent.click(screen.getByRole('button', { name: 'پس گرفتن' }));
    await waitFor(() => expect(box('کالای p2').value).toBe('۷'));
    expect(box('کالای p1').value).toBe('9');
  });

  it('says what the server said when the count cannot be taken back, and changes nothing', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ error: 'این شمارش قبلاً ثبت شده است.' }, 409)));
    const { onPosted } = open({ stockCounts: [mine()] }, fetchMock);
    fireEvent.click(screen.getByRole('button', { name: 'پس گرفتن' }));
    expect((await screen.findByRole('alert')).textContent).toContain('این شمارش قبلاً ثبت شده است.');
    expect(onPosted).not.toHaveBeenCalled();
    expect(box('کالای p1').value).toBe('');
  });
});

describe('for the one who decides', () => {
  const card = () => screen.getByRole('region', { name: 'شمارش‌های منتظر تأیید شما' });
  const sheet = () => screen.getByRole('dialog', { name: 'شمارش انبار دوم' });
  const openSheet = (over: Record<string, unknown> = {}, fetchMock?: Parameters<typeof open>[1]) => {
    const opened = open({ stockCounts: [held()], ...over }, fetchMock);
    fireEvent.click(within(card()).getByRole('button', { name: 'بازبینی شمارش انبار دوم، رضا انباردار' }));
    return opened;
  };

  it('a waiting count is on the page with who counted, how much and how long ago', () => {
    open({ stockCounts: [held()] });
    expect(card().textContent).toContain('شمارش انبار دوم، رضا انباردار');
    expect(card().textContent).toContain('۲ کالا، ۱ مغایرت، ۵ دقیقه پیش');
    expect(card().textContent).not.toMatch(DOT_BESIDE_DIGIT);
    expect(screen.queryByRole('note', { name: 'شمارش منتظر تأیید' })).toBeNull();
  });

  it('the sheet says what agreed, what differs and what it is worth, before anything is posted', () => {
    const { fetchMock } = openSheet();
    const text = sheet().textContent!;
    expect(text).toContain('رضا انباردار ۲ کالا را شمرده است. ۱ کالا درست بود و ۱ کالا مغایرت دارد.');
    expect(text).toContain('در برنامه ۱۰، شمرده ۷');
    expect(text).toContain('۳ عدد کم');
    expect(text).toContain('ارزش کسری ۱٬۵۰۰ تومان به بهای خرید.');
    expect(text).toContain('با تأیید شما موجودی ۱ کالا اصلاح می‌شود');
    // The counter's own words are shown; the words the program writes by itself are not.
    expect(text).not.toContain('انبارگردانی دوره‌ای');
    expect(text).not.toMatch(DOT_BESIDE_DIGIT);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('shows the words the counter wrote', () => {
    openSheet({ stockCounts: [held({ notes: 'شمارش پایان ماه' })] });
    expect(sheet().textContent).toContain('شرح شمارنده: شمارش پایان ماه');
  });

  it('tells no value to one who does not see what goods cost', () => {
    openSheet({ authContext: { active: true, businessId: 'biz_1', userId: 'usr_1', permissions: ['inventory.adjustment.create'], scopes: { costPriceAllowed: false } } });
    expect(sheet().textContent).not.toContain('ارزش');
  });

  it('posts the count on the owner’s word and says what changed', async () => {
    const { fetchMock, onPosted } = openSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'تأیید و ثبت شمارش' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith('شمارش رضا انباردار ثبت شد و موجودی ۱ کالا اصلاح شد ✓'));
    expect(callsTo(fetchMock)).toEqual([['/api/inventory/stock-counts/scr_1/post', {}]]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('sends the count back with a word, after asking for it', async () => {
    const { fetchMock, onPosted } = openSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'برگرداندن' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(within(sheet()).getByLabelText('چرا برمی‌گردد؟ (اختیاری)'), { target: { value: 'قفسهٔ سه را دوباره بشمار' } });
    fireEvent.click(within(sheet()).getByRole('button', { name: 'برگردان به رضا انباردار' }));
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith('شمارش به رضا انباردار برگشت.'));
    expect(callsTo(fetchMock)).toEqual([['/api/inventory/stock-counts/scr_1/return', { note: 'قفسهٔ سه را دوباره بشمار' }]]);
  });

  it('keeps the sheet and says why when the server refuses', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(answer({ error: 'پس از شمارش «کالای p1» بیشتر از تعداد شمرده‌شده از انبار بیرون رفته است؛ این کالا را دوباره بشمارید.' }, 409)));
    const { onPosted } = openSheet({}, fetchMock);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'تأیید و ثبت شمارش' }));
    expect((await within(sheet()).findByRole('alert')).textContent).toContain('بیشتر از تعداد شمرده‌شده از انبار بیرون رفته است');
    expect(onPosted).not.toHaveBeenCalled();
  });

  it('closes without doing anything', () => {
    const { fetchMock } = openSheet();
    fireEvent.click(within(sheet()).getByRole('button', { name: 'بستن' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
