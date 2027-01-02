// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import type { Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { GoodsInsightView } from '../goods/GoodsInsight.tsx';
import { appSnapshot } from './appTestKit.tsx';

const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;

const item = (id: string, name: string, over: Partial<Product> = {}) =>
  ({ id, businessId: 'b', sku: id, name, unit: 'کیسه', unitPriceRial: 1000, costPriceRial: 600, stockQty: 10, minStockThreshold: 1, ...over }) as Product;
const line = (productId: string, qty: number, netRial: number) => ({ productId, description: productId, qty, unitPriceRial: Math.round(netRial / qty), netRial });
const invoice = (id: string, over: Record<string, unknown>) => ({
  id, number: id.toUpperCase(), type: 'sale', status: 'confirmed', partyId: 'c1', partyName: 'مشتری یک', issueDateIso: '2027-01-01', grandTotalRial: 0, lines: [], ...over,
});

const PRODUCTS = [
  item('a', 'برنج طارم', { costPriceRial: 1_250_000 }),
  item('b', 'برنج دودی'),
  item('c', 'چای سیاه', { unit: 'بسته', stockQty: 4 }),
  item('d', 'عدس قرمز', { stockQty: 40, costPriceRial: 500 }),
];
const INVOICES = [
  invoice('f1', { grandTotalRial: 850_000, lines: [line('a', 70, 700_000), line('b', 15, 150_000)] }),
  invoice('f2', { grandTotalRial: 150_000, lines: [line('a', 10, 100_000), line('c', 5, 50_000)] }),
  invoice('f3', { grandTotalRial: 150_000, lines: [] }),
  invoice('p1', { type: 'purchase', partyId: 's1', partyName: 'تأمین الف', issueDateIso: '2027-01-01', grandTotalRial: 1_000_000, lines: [line('a', 1, 1_000_000)] }),
  invoice('p2', { type: 'purchase', partyId: 's2', partyName: 'تأمین ب', issueDateIso: '2027-01-05', grandTotalRial: 1_250_000, lines: [line('a', 1, 1_250_000)] }),
];

const auth = (costPriceAllowed: boolean) => ({ active: true, businessId: 'biz', userId: 'u', isOwnerOrAdmin: costPriceAllowed, activeRoles: [], permissions: [], scopes: { costPriceAllowed } });
const open = (over: Record<string, unknown> = {}) =>
  render(<GoodsInsightView workspace={appSnapshot({ products: PRODUCTS, invoices: INVOICES, authContext: auth(true), ...over }) as unknown as WorkspaceSnapshot} />);
const card = (name: string) => screen.getByRole('region', { name });
const rowsOf = (name: string) => [...card(name).querySelectorAll('[data-insight-row]')].map((r) => r.textContent);

afterEach(cleanup);

describe('what the invoices say about the goods, in plain words', () => {
  it('names the few goods that make the sales and says how much of it', () => {
    open();
    expect(card('کالاهایی که فروش را می‌سازند').textContent).toContain('۱ کالا از ۴ کالا، ۸۰٪ فروش را می‌آورد.');
    expect(rowsOf('کالاهایی که فروش را می‌سازند')).toEqual(['برنج طارم۸۰٪ فروش']);
  });

  it('says which goods sell little and which sit unsold; what they are worth only to one who sees costs', () => {
    open();
    expect(card('کم‌فروش‌ها').textContent).toContain('۱ کالا روی هم ۵٪ فروش را می‌آورد و ۲۴۰ تومان موجودی دارد.');
    expect(rowsOf('کم‌فروش‌ها')).toEqual(['چای سیاه۵٪ فروش، موجودی ۲۴۰ تومان']);
    expect(card('در انبار مانده و فروش نرفته').textContent).toContain('۱ کالا موجودی دارد ولی در فاکتورهای ثبت‌شده هیچ فروشی ندارد. ارزش این موجودی ۲٬۰۰۰ تومان است.');
    expect(rowsOf('در انبار مانده و فروش نرفته')).toEqual(['عدس قرمز۴۰ کیسه، ۲٬۰۰۰ تومان']);
    cleanup();
    open({ authContext: auth(false) });
    expect(card('کم‌فروش‌ها').textContent).toContain('۱ کالا روی هم ۵٪ فروش را می‌آورد.');
    expect(rowsOf('کم‌فروش‌ها')).toEqual(['چای سیاه۵٪ فروش']);
    expect(rowsOf('در انبار مانده و فروش نرفته')).toEqual(['عدس قرمز۴۰ کیسه']);
    expect(document.body.textContent).not.toContain('تومان موجودی');
  });

  it('tells where the purchase price moved, only to one who sees costs', () => {
    open();
    expect(rowsOf('قیمت خرید عوض شده')).toEqual([`برنج طارمتأمین ب، ${jalaliDateLabel('2027-01-05')}از ۱۰۰٬۰۰۰ به ۱۲۵٬۰۰۰ تومان۲۵٪ گران‌تر`]);
    cleanup();
    open({ authContext: auth(false) });
    expect(screen.queryByRole('region', { name: 'قیمت خرید عوض شده' })).toBeNull();
  });

  it('points at two invoices that look like one entered twice', () => {
    open();
    expect(rowsOf('فاکتورهایی که شبیه هم‌اند')).toEqual([`F3 و F2فروش، مشتری یک، ۱۵٬۰۰۰ تومان، ${jalaliDateLabel('2027-01-01')}`]);
    expect(card('فاکتورهایی که شبیه هم‌اند').textContent).toContain('شاید یکی دو بار ثبت شده باشد');
  });

  it('does not call a small share nothing: goods that sold a little are under a tenth of a percent, not zero', () => {
    const big = item('a', 'برنج طارم');
    const tiny = item('t', 'نمک', { stockQty: 3 });
    open({ products: [big, tiny], invoices: [invoice('f1', { grandTotalRial: 10_000_000, lines: [line('a', 1, 9_999_000), line('t', 1, 1_000)] })] });
    expect(rowsOf('کم‌فروش‌ها')).toEqual(['نمککمتر از ۰٫۱٪ فروش، موجودی ۱۸۰ تومان']);
    expect(card('کم‌فروش‌ها').textContent).toContain('۱ کالا روی هم کمتر از ۰٫۱٪ فروش را می‌آورد');
  });

  it('draws no card that has nothing to say, and says plainly when nothing is sold yet', () => {
    open({ invoices: [] });
    expect(screen.queryAllByRole('region')).toHaveLength(0);
    expect(screen.getByText('هنوز فروشی ثبت نشده است. پس از چند فاکتور فروش، اینجا می‌گوید کدام کالاها فروش را می‌سازند و کدام‌ها در انبار مانده‌اند.')).toBeTruthy();
  });

  it('uses no word of an analyst, no table and no dot beside a digit', () => {
    open();
    const text = document.body.textContent ?? '';
    for (const word of ['ABC', 'پارتو', 'تجمعی', 'کلاس', 'رده', 'سه‌جانبه', 'نرخ پایه']) expect(text).not.toContain(word);
    expect(text).not.toMatch(DOT_BESIDE_DIGIT);
    expect(document.querySelector('table')).toBeNull();
  });

  it('draws ten rows of a long list and the rest on asking', () => {
    const many = Array.from({ length: 25 }, (_, i) => item(`g${i}`, `کالای ${String(i).padStart(2, '0')}`, { stockQty: 5 }));
    open({ products: [item('a', 'برنج طارم'), ...many], invoices: [invoice('f1', { grandTotalRial: 10, lines: [line('a', 1, 10)] })] });
    expect(rowsOf('در انبار مانده و فروش نرفته')).toHaveLength(10);
    fireEvent.click(within(card('در انبار مانده و فروش نرفته')).getByRole('button', { name: '۱۰ کالای دیگر' }));
    expect(rowsOf('در انبار مانده و فروش نرفته')).toHaveLength(20);
    fireEvent.click(within(card('در انبار مانده و فروش نرفته')).getByRole('button', { name: '۵ کالای دیگر' }));
    expect(rowsOf('در انبار مانده و فروش نرفته')).toHaveLength(25);
  });
});
