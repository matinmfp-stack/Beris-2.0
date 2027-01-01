// Each person's own desk: the buttons of their job, and what is waiting for them and nobody else.
import { describe, expect, it } from 'vitest';
import type { RoleId } from '../../engine/osContracts.ts';
import type { InvoiceRecord } from '../../engine/types.ts';
import type { PermissionKey } from '../../navigation/navigationRegistry.ts';
import { roleDesk, waitingForMe } from '../roleDesk.ts';

const may = (...allowed: PermissionKey[]) => (permission: PermissionKey) => allowed.includes(permission);
const everything = () => true;
const ids = (role: RoleId, allowed: (permission: PermissionKey) => boolean) => roleDesk(role, allowed).actions.map((action) => action.id);

describe('the buttons of a desk', () => {
  it('begin with the work of that job: a seller sells, a buyer buys, a keeper keeps the stock', () => {
    expect(ids('sales', everything)[0]).toBe('sale');
    expect(ids('buyer', everything)[0]).toBe('purchase');
    expect(ids('warehouse', everything)[0]).toBe('stock');
    expect(ids('accountant', everything)[0]).toBe('settlement');
    expect(ids('admin', everything)[0]).toBe('sale');
  });

  it('are at most four, and never one the server would refuse', () => {
    for (const role of ['admin', 'accountant', 'buyer', 'warehouse', 'sales', 'hr', 'restricted'] as RoleId[]) {
      expect(ids(role, everything).length).toBeLessThanOrEqual(4);
    }
    expect(ids('sales', may('create_sale', 'create_party'))).toEqual(['sale', 'party', 'sale_return']);
    expect(ids('sales', may())).toEqual([]);
    // A keeper who may not add goods is not shown the button.
    expect(ids('warehouse', may('view_inventory'))).toEqual(['stock', 'scan']);
  });

  it('are named for the job, not for the form behind them', () => {
    const label = (role: RoleId, id: string) => roleDesk(role, everything).actions.find((action) => action.id === id)?.labelFa;
    expect(label('sales', 'party')).toBe('مشتری جدید');
    expect(label('buyer', 'party')).toBe('تأمین‌کنندهٔ جدید');
    expect(label('sales', 'settlement')).toBe('دریافت از مشتری');
    expect(label('buyer', 'scan')).toBe('اسکن فاکتور خرید');
  });

  it('name the figures beside them for what that job watches', () => {
    expect(roleDesk('warehouse', everything).figuresFa).toBe('انبار امروز');
    expect(roleDesk('sales', everything).figuresFa).toBe('فروش من');
    expect(roleDesk('buyer', everything).figuresFa).toBe('خرید و تأمین');
    expect(roleDesk('admin', everything).figuresFa).toBe('پول و مطالبات');
    // Only the desks that sell are shown how sales went.
    expect([roleDesk('sales', everything).salesTrend, roleDesk('warehouse', everything).salesTrend, roleDesk('buyer', everything).salesTrend]).toEqual([true, false, false]);
  });

  it('offer questions that job would ask', () => {
    expect(roleDesk('warehouse', everything).ask.slice(0, 2)).toEqual(['low_stock', 'stock_value']);
    expect(roleDesk('buyer', everything).ask[0]).toBe('purchases');
    expect(roleDesk('sales', everything).ask[0]).toBe('sales');
  });
});

const inv = (id: string, over: Partial<InvoiceRecord> = {}) =>
  ({ id, number: `DRAFT-${id}`, type: 'sale', docKind: 'invoice', status: 'draft', partyId: 'p', partyName: 'مشتری', createdBy: 'u_seller', grandTotalRial: 1_000_000, lines: [], ...over }) as unknown as InvoiceRecord;
const returned = { approval: { status: 'returned' } } as Partial<InvoiceRecord>;
const cut = { priceChange: { lines: [], extraDiscountRial: 10 } } as Partial<InvoiceRecord>;

describe('what waits for a person', () => {
  const invoices = [
    inv('1'), inv('2', cut), inv('3', { type: 'purchase', createdBy: 'u_buyer' }), inv('4', returned), inv('5', { status: 'confirmed' }),
    inv('6', { docKind: 'quote' }), inv('7', { createdBy: 'u_other', ...returned }),
  ];
  const rows = (over: Partial<Parameters<typeof waitingForMe>[0]>) => waitingForMe({ invoices, userId: 'u_x', mayConfirm: () => false, halfWritten: 0, ...over });

  it('for whoever approves: the invoices they can approve, with how many are under the price list', () => {
    const [first] = rows({ userId: 'u_owner', mayConfirm: () => true });
    expect(first).toMatchObject({ id: 'approve', open: 'approvals', tone: 'act' });
    expect(first.textFa).toBe('۳ فاکتور منتظر تأیید شما، ۱ فاکتور زیر قیمت فهرست');
    // Somebody who approves sales only is not told of purchases.
    expect(rows({ userId: 'u_acc', mayConfirm: (draft) => draft.type === 'sale' })[0].textFa).toBe('۲ فاکتور منتظر تأیید شما، ۱ فاکتور زیر قیمت فهرست');
    // The answer is asked for each invoice, so one above this person's limit is left to whoever may post it.
    expect(rows({ userId: 'u_acc', mayConfirm: (draft) => draft.id !== '2' })[0].textFa).toBe('۲ فاکتور منتظر تأیید شما');
  });

  it('for a seller: what came back first, then what they sent and cannot post themselves, never as a queue to approve', () => {
    const mine = rows({ userId: 'u_seller' });
    expect(mine.map((row) => row.id)).toEqual(['returned', 'sent']);
    expect(mine[0]).toMatchObject({ textFa: '۱ فاکتور شما برگشت خورده است', tone: 'warn', open: 'sales' });
    expect(mine[1]).toMatchObject({ textFa: '۲ فاکتور فرستاده‌اید که منتظر تأیید است', tone: 'quiet', open: 'sales' });
  });

  it('for a buyer the same rows lead to purchases', () => {
    expect(rows({ userId: 'u_buyer' })).toMatchObject([{ id: 'sent', textFa: '۱ فاکتور فرستاده‌اید که منتظر تأیید است', open: 'purchases' }]);
  });

  it('half-written invoices of this device, with the way back to them', () => {
    expect(rows({ halfWritten: 2 })).toMatchObject([{ id: 'half', textFa: '۲ فاکتور نیمه‌کاره روی این دستگاه دارید', open: 'resume' }]);
  });

  it('nothing for somebody with nothing waiting: a keeper is not shown the drafts of others', () => {
    expect(rows({ userId: 'u_keeper' })).toEqual([]);
  });

  it('for whoever sets prices: the goods bought dearer whose sale price nobody has looked at since', () => {
    expect(rows({ userId: 'u_keeper', priceReviews: 3 })).toEqual([
      { id: 'prices', textFa: 'قیمت فروش ۳ کالا پس از خرید گران‌تر بازبینی نشده است', textEn: '3 sale price(s) to look at after a dearer purchase', tone: 'act', open: 'prices' },
    ]);
    // after what is theirs to approve, before what they left half-written
    expect(rows({ userId: 'u_owner', mayConfirm: () => true, halfWritten: 1, priceReviews: 1 }).map((row) => row.id)).toEqual(['approve', 'prices', 'half']);
    expect(rows({ userId: 'u_keeper', priceReviews: 0 })).toEqual([]);
  });

  it('never puts the separating dot beside a number', () => {
    const all = [...rows({ userId: 'u_owner', mayConfirm: () => true, halfWritten: 3, priceReviews: 2 }), ...rows({ userId: 'u_seller' })];
    for (const row of all) expect(row.textFa).not.toMatch(/[·•]/);
  });
});
