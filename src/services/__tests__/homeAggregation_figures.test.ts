import { describe, expect, it } from 'vitest';
import type { InvoiceRecord } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { buildHomeDataBundle } from '../homeAggregation.ts';

const AS_OF = '2026-12-22';
const doc = (id: string, over: Partial<InvoiceRecord>): InvoiceRecord =>
  ({
    id, number: id, type: 'sale', status: 'confirmed', docKind: 'invoice', partyId: 'p', partyName: 'مشتری',
    issueDateIso: '2026-12-20', dueDateIso: '2026-12-30', grandTotalRial: 1000, remainingCreditRial: 0, lines: [], ...over,
  }) as InvoiceRecord;

const workspace = (over: Partial<WorkspaceSnapshot>) =>
  ({
    business: { id: 'b', settings: {} }, businesses: [], users: [], parties: [], products: [], warehouses: [], batches: [],
    inventoryMovements: [], contracts: [], invoices: [], checks: [], expenses: [], journalEntries: [], reviewQueue: [], auditLogs: [],
    messages: [], aiMemories: [], automations: [], paymentPromises: [], employees: [], fixedAssets: [], loans: [], userPolicies: [], workPods: [],
    ...over,
  }) as unknown as WorkspaceSnapshot;

const salesKpi = (id: string, invoices: InvoiceRecord[]) =>
  buildHomeDataBundle(workspace({ invoices }), 'sales', 'all', AS_OF).kpis.find((k) => k.id === id);

describe('open orders on the sales home', () => {
  it('counts sales documents only', () => {
    const kpi = salesKpi('kpi_open_orders', [
      doc('sale-order', { status: 'draft', docKind: 'order' }),
      doc('sale-quote', { status: 'draft', docKind: 'quote' }),
      doc('purchase-order', { type: 'purchase', status: 'draft', docKind: 'order' }),
      doc('purchase-draft', { type: 'purchase', status: 'draft' }),
      doc('return-draft', { type: 'sale_return', status: 'draft' }),
      doc('closed-quote', { status: 'converted', docKind: 'quote' }),
    ]);
    expect(kpi?.relatedRecords.map((r) => r.id)).toEqual(['sale-order', 'sale-quote']);
    expect(kpi?.value).toBe(2);
  });
});

describe('confirmed sales on the sales home', () => {
  const invoices = [
    doc('now', { grandTotalRial: 1000 }),
    doc('now-return', { type: 'sale_return', grandTotalRial: 400 }),
    doc('draft-return', { type: 'sale_return', status: 'draft', grandTotalRial: 50 }),
    doc('before', { issueDateIso: '2026-11-10', grandTotalRial: 2000 }),
    doc('before-return', { type: 'sale_return', issueDateIso: '2026-11-12', grandTotalRial: 1200 }),
  ];

  it('is net of confirmed returns and says so', () => {
    const kpi = salesKpi('kpi_sales_total', invoices);
    expect(kpi?.value).toBe(1400);
    expect(kpi?.formulaFa).toContain('برگشت از فروش');
    expect(kpi?.trace.formula).toContain('برگشت از فروش');
  });

  it('compares net sales with net sales of the period before', () => {
    // 1000 - 400 = 600 against 2000 - 1200 = 800
    expect(salesKpi('kpi_sales_total', invoices)?.comparison?.deltaPct).toBe(-25);
  });
});

describe('due cheques on the home', () => {
  it('names the cheques it counts: in flow and deposited, not endorsed', () => {
    const cheque = (id: string, status: string) => ({
      id, serialNumber: id, status, direction: 'receivable', partyId: 'p', partyName: 'مشتری', amountRial: 100, dueDateIso: AS_OF,
    });
    const checks = [cheque('flow', 'in_flow'), cheque('bank', 'deposited'), cheque('endorsed', 'endorsed')];
    const bundle = buildHomeDataBundle(workspace({ checks: checks as never }), 'admin', 'all', AS_OF);
    const trace = bundle.priorities.find((p) => p.id === 'prio_due_checks')?.trace;
    expect(trace?.documentIds).toEqual(['flow', 'bank']);
    expect(trace?.formula).toContain('خوابانده به بانک');
    expect(trace?.formula).not.toContain('واگذار');
  });
});

describe('SAL-08: overdue debt on the home', () => {
  it('adds up what is past its due date, not the whole balance of a late customer', () => {
    const sale = (id: string, dueDateIso: string, remainingCreditRial: number) =>
      doc(id, { dueDateIso, remainingCreditRial, grandTotalRial: remainingCreditRial, partyId: 'p1' });
    const bundle = buildHomeDataBundle(
      workspace({
        parties: [{ id: 'p1', businessId: 'b', name: 'کلینیک', type: 'customer' }] as never,
        invoices: [sale('late', '2026-12-10', 60_000_000), sale('open', '2027-01-20', 400_000_000)],
        journalEntries: [
          { id: 'j', referenceId: 'late', dateIso: AS_OF, lines: [{ accountCode: '1100', debitRial: 460_000_000, creditRial: 0, partyId: 'p1' }] },
        ] as never,
      }),
      'admin', 'all', AS_OF
    );
    const insight = bundle.insights.find((i) => i.id === 'ins_overdue_aging');
    expect(insight?.observationFa).toContain('۶٬۰۰۰٬۰۰۰ تومان');
    expect(insight?.observationFa).not.toContain('۴۶٬۰۰۰٬۰۰۰');
  });
});
