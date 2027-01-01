import { describe, expect, it } from 'vitest';
import { runLocalDeterministicAgent } from '../agent.ts';
import type { WorkspaceSnapshot } from '../../../src/types/workspace.ts';

const snapshot = (unitPriceRial: number, costPriceRial: number) =>
  ({
    business: { id: 'biz_t', name: 'تست', tradeSegment: 'general', settings: {} },
    authContext: { permissions: ['sales.invoice.create', 'procurement.purchase_order.create'] },
    parties: [{ id: 'p1', businessId: 'biz_t', name: 'سوپرمارکت امید', type: 'both' }],
    products: [{ id: 'pr1', name: 'برنج', sku: 'B', unit: 'کیسه', stockQty: 10, minStockThreshold: 1, unitPriceRial, costPriceRial }],
    invoices: [], checks: [], expenses: [], batches: [], warehouses: [], journalEntries: [], reviewQueue: [], aiMemories: [], workTasks: [],
  }) as unknown as WorkspaceSnapshot;
const session = { userId: 'u1', role: 'owner' as const, name: 'مالک' };
const ask = (question: string, s: WorkspaceSnapshot) => runLocalDeterministicAgent(question, s, session, {}, 'fa');

describe('WRK-58: the assistant makes no draft without a price', () => {
  it.each([
    ['برای سوپرمارکت امید ۳ کیسه برنج فاکتور فروش بزن', 'قیمت فروش'],
    ['از سوپرمارکت امید ۳ کیسه برنج خرید ثبت کن', 'قیمت خرید'],
  ])('says which price is missing: %s', (question, missing) => {
    const res = ask(question, snapshot(0, 0));
    expect(res.preparedDraft).toBeUndefined();
    expect(res.reply).toContain('برنج');
    expect(res.reply).toContain(missing);
    expect(res.suggestedActions.length).toBeGreaterThan(0);
  });

  it('still makes a priced draft, and does not call its total final', () => {
    const res = ask('برای سوپرمارکت امید ۳ کیسه برنج فاکتور فروش بزن', snapshot(2_000_000, 1_500_000));
    expect(res.preparedDraft?.grandTotalRial).toBe(6_000_000);
    expect(res.reply).not.toContain('جمع کل قطعی');
  });

  it('does not repeat an old invoice at a price of zero', () => {
    const s = snapshot(0, 0);
    s.invoices = [{ id: 'i1', number: 'F-1', status: 'confirmed', type: 'sale', partyId: 'p1', partyName: 'سوپرمارکت امید', lines: [{ description: 'برنج', qty: 2 }] }] as never;
    const res = ask('فاکتور ماه قبل سوپرمارکت امید را دوباره بزن', s);
    expect(res.preparedDraft).toBeUndefined();
    expect(res.reply).toContain('قیمت فروش');
  });
});
