import { describe, expect, it } from 'vitest';
import { runLocalDeterministicAgent } from '../agent.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';

const ALL = ['finance.reports.read', 'finance.journal.read', 'sales.customer.read', 'procurement.supplier.read', 'inventory.item.read', 'sales.invoice.create', 'procurement.purchase_order.create'];
const BUYER = ['procurement.supplier.read', 'inventory.item.read', 'procurement.purchase_order.create'];

const snapshot = (permissions: string[]) =>
  ({
    business: { id: 'biz_t', name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions },
    parties: [
      { id: 'p1', businessId: 'biz_t', name: 'کارخانهٔ نمونه', type: 'supplier' },
      { id: 'p2', businessId: 'biz_t', name: 'سوپرمارکت امید', type: 'customer' },
    ],
    products: [
      { id: 'pr1', name: 'برنج ۱۰ کیلویی', sku: 'B', unit: 'کیسه', stockQty: 40, minStockThreshold: 5, unitPriceRial: 2_000_000, costPriceRial: 1_500_000 },
      { id: 'pr2', name: 'ماکارونی', sku: 'M', unit: 'بسته', stockQty: 1, minStockThreshold: 5, unitPriceRial: 200_000, costPriceRial: 100_000 },
    ],
    // The factory is owed 21,000,000 toman.
    journalEntries: permissions.includes('finance.journal.read')
      ? [{ id: 'j1', businessId: 'biz_t', date: '2026-12-01', dateIso: '2026-12-01', referenceType: 'invoice', referenceId: 'i1', description: 'خرید', lines: [
          { accountCode: '5101', accountName: 'خرید', debitRial: 210_000_000, creditRial: 0 },
          { accountCode: '2100', accountName: 'حساب‌های پرداختنی', debitRial: 0, creditRial: 210_000_000, partyId: 'p1' },
        ] }]
      : [],
    partyBalances: permissions.includes('finance.journal.read') ? undefined : [],
    invoices: [], checks: [], expenses: [], batches: [], warehouses: [], reviewQueue: [], aiMemories: [], workTasks: [],
  }) as unknown as WorkspaceSnapshot;
const ask = (question: string, permissions = ALL) =>
  runLocalDeterministicAgent(question, snapshot(permissions), { userId: 'u1', role: 'owner', name: 'مالک' }, {}, 'fa');
const examplesIn = (reply: string) => [...reply.matchAll(/«([^«»]+)»/g)].map((m) => m[1]);

describe('WRK-56: what was not understood is said, not answered with something else', () => {
  it.each(['هوا فردا بارانی است', 'سلام', 'قالی سبز دیوار'])('gives three examples instead of a cash summary: %s', (question) => {
    const res = ask(question);
    expect(res.reply).not.toContain('نقد و بانک فعلی');
    expect(res.reply).not.toContain('مجاز نیست');
    expect(examplesIn(res.reply)).toHaveLength(3);
    if (question !== 'سلام') expect(res.reply).toContain('متوجه');
  });

  it.each([[ALL], [BUYER], [[] as string[]]])('offers only examples this person really gets an answer to (%#)', (permissions) => {
    const examples = examplesIn(ask('قالی سبز دیوار', permissions).reply);
    expect(examples).toHaveLength(3);
    for (const example of examples) {
      const reply = ask(example, permissions).reply;
      expect(reply, example).not.toContain('متوجه');
      expect(reply, example).not.toContain('مجاز نیست');
      expect(reply, example).not.toContain('نمایش داده نمی‌شود');
    }
  });

  it.each(['خلاصه مالی را بگو', 'موجودی نقد و بانک', 'سود ما چطور است', 'وضعیت نقدینگی'])('still answers about money: %s', (question) => {
    expect(ask(question).reply).toContain('نقد و بانک فعلی');
  });

  it('answers about the goods that were named', () => {
    const res = ask('موجودی برنج چقدر است');
    expect(res.reply).toContain('برنج ۱۰ کیلویی');
    expect(res.reply).toContain('۴۰ کیسه');
    expect(res.reply).not.toContain('ماکارونی');
    expect(ask('موجودی زعفران چقدر است').reply).toContain('زعفران');
    expect(ask('موجودی انبار را بگو').reply).toContain('ماکارونی');
  });

  it('says what it cannot do, and the right way', () => {
    const remove = ask('فاکتور F-1005 را حذف کن');
    expect(remove.reply).toContain('حذف نمی‌');
    expect(remove.reply).toContain('برگردان');
    expect(ask('به سوپرمارکت امید پیامک بزن').reply).toContain('پیام');
    expect(ask('به سوپرمارکت امید پیامک بزن').reply).not.toContain('مانده');
  });

  it('asks which goods, or whom, when a draft was asked for and one of them is not known', () => {
    const goods = ask('برای سوپرمارکت امید ۲ عدد زعفران فاکتور فروش بزن');
    expect(goods.preparedDraft).toBeUndefined();
    expect(goods.reply).toContain('کالا');
    expect(goods.reply).not.toContain('مانده');
    const whom = ask('برای مغازهٔ سر کوچه ۲ عدد ماکارونی فاکتور فروش بزن');
    expect(whom.preparedDraft).toBeUndefined();
    expect(whom.reply).toContain('طرف‌حساب');
  });
});

describe('WRK-57: a balance that is not known is not called zero', () => {
  it('tells a buyer whom to ask, and the owner the figure', () => {
    const buyer = ask('حساب کارخانهٔ نمونه چقدر است', BUYER);
    expect(buyer.reply).toContain('نمایش داده نمی‌شود');
    expect(buyer.reply).toContain('حسابدار');
    expect(buyer.reply).not.toMatch(/۰ تومان|ریسک/);
    expect(JSON.stringify(buyer.evidence ?? [])).not.toContain('کارخانه');
    expect(ask('حساب کارخانهٔ نمونه چقدر است').reply).toContain('۲۱٬۰۰۰٬۰۰۰');
  });
});
