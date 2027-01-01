import { describe, expect, it } from 'vitest';
import { executeDeterministicTool, runLocalDeterministicAgent } from '../agent.ts';
import { LocalPersianRuleProvider } from '../provider.ts';
import { itemsInSentence, partyInSentence } from '../spokenItems.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';

const product = (id: string, name: string, unit = 'عدد', unitPriceRial = 1_000_000) => ({ id, name, sku: id, unit, stockQty: 500, minStockThreshold: 1, unitPriceRial, costPriceRial: 800_000 });
const products = [
  product('oil', 'روغن آفتابگردان ۱.۵ لیتری', 'بطری'),
  product('paste', 'رب گوجه‌فرنگی'),
  product('pasta', 'ماکارونی فرمی', 'بسته'),
  product('rice_ir', 'برنج ایرانی', 'کیسه'),
  product('rice_in', 'برنج هندی', 'کیسه'),
  product('milk1', 'شیر ۱ لیتری'),
  product('milk5', 'شیر ۵ لیتری'),
];
const parties = [
  { id: 'omid', name: 'سوپرمارکت امید', type: 'customer' },
  { id: 'reza1', name: 'علی رضایی', type: 'customer' },
  { id: 'reza2', name: 'مریم رضایی', type: 'customer' },
];
const read = (text: string) => itemsInSentence(text, products);
const list = (text: string) => read(text).items.map((i) => `${i.qty} ${i.product.id}`);

describe('SAL-05: every item of a spoken order becomes its own row', () => {
  it.each([
    ['برای سوپرمارکت امید ۱۲ روغن، ۲۴ رب و ۳۰ ماکارونی فاکتور فروش بزن', ['12 oil', '24 paste', '30 pasta']],
    ['به سوپرمارکت امید روغن ۱۲ تا، رب ۲۴ تا بفروش', ['12 oil', '24 paste']],
    ['روغن ۱۲ تا رب ۲۴ تا بفروش', ['12 oil', '24 paste']],
    ['۱۲ روغن ۲۴ رب بفروش', ['12 oil', '24 paste']],
    ['بیست و چهار عدد رب و سه کیسه برنج ایرانی بفروش ۳۰ روزه', ['24 paste', '3 rice_ir']],
    ['۲۰ شیر ۵ بفروش', ['20 milk5']],
    ['۶ روغن آفتابگردان ۱.۵ لیتری و ۴ شیر ۵ لیتری بفروش', ['6 oil', '4 milk5']],
  ])('%s', (text, rows) => {
    expect(list(text)).toEqual(rows);
    expect(read(text).problemFa).toBeUndefined();
  });

  it.each([
    ['۱۲ روغن و ۵ شامپو بفروش', 'شامپو'],
    ['۳ کیسه برنج بفروش', 'برنج هندی'],
    ['۲ شیر بفروش', 'شیر ۵ لیتری'],
    ['۱۲ روغن و رب بفروش', 'رب گوجه‌فرنگی'],
    ['روغن بفروش', 'تعداد'],
    ['شیر ۵ عدد بفروش', 'شیر ۱ لیتری'],
    ['یک و نیم کیسه برنج ایرانی بفروش', 'تعداد'],
    ['۳ کارتن روغن بفروش', 'بطری'],
  ])('asks and prepares nothing when a part is not certain: %s', (text, mentioned) => {
    expect(read(text).problemFa).toContain(mentioned);
  });

  it('names the words of the list that are in no row', () => {
    expect(read('۱۲ روغن، چای و ۲۴ رب بفروش').leftOut).toEqual(['چای']);
    expect(read('لطفاً ۱۲ روغن و ۲۴ رب نسیه برای امید بفروش', ).leftOut).toEqual([]);
  });
});

describe('SAL-05: the party is the one that was named', () => {
  it('asks when two people fit, and does not find a name inside another word', () => {
    expect(partyInSentence('به رضایی ۵ روغن بفروش', parties).problemFa).toContain('مریم رضایی');
    expect(partyInSentence('به مریم رضایی ۵ روغن بفروش', parties).party?.id).toBe('reza2');
    expect(partyInSentence('به امید ۵ روغن بفروش', parties).party?.id).toBe('omid');
    expect(partyInSentence('با امیدواری ۵ روغن بفروش', parties)).toEqual({});
    // A word that every order has is not a name, even where a party is called so.
    expect(partyInSentence('فروش امروز چقدر بود', [{ name: 'بازرگانی امروز' }])).toEqual({});
    expect(partyInSentence('وضعیت رضایی', parties, { wholeName: true })).toEqual({});
  });
});

const snapshot = {
  business: { id: 'biz_t', name: 'تست', tradeSegment: 'general', settings: {} },
  authContext: { permissions: ['sales.invoice.create', 'procurement.purchase_order.create'] },
  parties: parties.map((p) => ({ ...p, businessId: 'biz_t' })), products,
  invoices: [], checks: [], expenses: [], batches: [], warehouses: [], journalEntries: [], reviewQueue: [], aiMemories: [], workTasks: [],
} as unknown as WorkspaceSnapshot;
const session = { userId: 'u1', role: 'owner' as const, name: 'مالک' };

describe('SAL-05: all three ways to a draft read it the same', () => {
  it('the assistant without a model', () => {
    const res = runLocalDeterministicAgent('برای سوپرمارکت امید ۱۲ روغن، ۲۴ رب و ۳۰ ماکارونی فاکتور فروش بزن', snapshot, session, {}, 'fa');
    expect(res.preparedDraft?.lines.map((l) => [l.productId, l.qty])).toEqual([['oil', 12], ['paste', 24], ['pasta', 30]]);
    const unsure = runLocalDeterministicAgent('برای سوپرمارکت امید ۱۲ روغن و ۵ شامپو فاکتور فروش بزن', snapshot, session, {}, 'fa');
    expect(unsure.preparedDraft).toBeUndefined();
    expect(unsure.reply).toContain('شامپو');
  });

  it('the command box without a model', async () => {
    const rules = new LocalPersianRuleProvider();
    const ask = (text: string) => rules.parseCommand(text, { parties, products } as never);
    expect((await ask('به سوپرمارکت امید ۱۲ روغن و ۲۴ رب بفروش')).lines?.map((l) => [l.productId, l.qty])).toEqual([['oil', 12], ['paste', 24]]);
    const unsure = await ask('به سوپرمارکت امید ۳ کیسه برنج بفروش');
    expect(unsure.action).toBe('clarify');
    expect(unsure.clarifyingQuestion).toContain('برنج هندی');
  });

  it('a model that names goods loosely, or leaves the number out', () => {
    const tool = (args: Record<string, unknown>) => executeDeterministicTool('prepare_document_draft', { invoiceType: 'sale', partyName: 'سوپرمارکت امید', ...args }, snapshot, session, {}) as { error?: string; linesCount?: number };
    expect(tool({ items: [{ productName: 'روغن', qty: 12 }, { productName: 'رب', qty: 24 }] }).linesCount).toBe(2);
    expect(tool({ items: [{ productName: 'برنج', qty: 2 }] }).error).toContain('برنج هندی');
    expect(tool({ items: [{ productName: 'روغن' }] }).error).toContain('تعداد');
    expect(tool({ items: [{ productName: '', qty: 3 }] }).error).toBeTruthy();
    expect(tool({ partyName: '', items: [{ productName: 'روغن', qty: 1 }] }).error).toBeTruthy();
    expect(tool({ partyName: 'رضایی', items: [{ productName: 'روغن', qty: 1 }] }).error).toContain('مریم رضایی');
  });
});
