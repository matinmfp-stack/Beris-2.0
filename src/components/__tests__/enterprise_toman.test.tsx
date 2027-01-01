// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nContext, buildI18nValue } from '../../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { EnterpriseOpsView } from '../enterprise/EnterpriseOpsView.tsx';

const workspace = {
  products: [{ id: 'prd', name: 'شکر', unit: 'کیلو', unitPriceRial: 500_000, costPriceRial: 400_000, stockQty: 10, minStockThreshold: 0 }],
  warehouses: [{ id: 'wh', name: 'انبار', code: 'W', location: '', isDefault: true }],
  parties: [{ id: 'pty', name: 'پخش نمونه', type: 'supplier' }],
  users: [], invoices: [],
} as unknown as WorkspaceSnapshot;

const line = { productId: 'prd', productName: 'شکر', qty: 10, unitPriceRial: 123_456 };
const answers: Record<string, unknown> = {
  '/api/enterprise/procurement': {
    requisitions: [
      { id: 'pr1', number: 'PR-1001', requestedByName: 'مالک', status: 'pending_approval', estimatedTotalRial: 10, lines: [], convertedPoId: null, createdAtIso: '' },
      { id: 'pr2', number: 'PR-1002', requestedByName: 'مالک', status: 'converted', estimatedTotalRial: 10, lines: [], convertedPoId: 'po', createdAtIso: '' },
    ],
    orders: [{ id: 'po', number: 'PO-1001', supplierId: 'pty', supplierName: 'پخش نمونه', warehouseId: 'wh', status: 'partially_received', totalAmountRial: 1_234_560, lines: [line], createdAtIso: '' }],
    grns: [{ id: 'g', number: 'GRN-1001', poId: 'po', supplierName: 'پخش نمونه', status: 'qc_pending', totalReceivedValueRial: 10, receivedDateIso: '2026-12-22', lines: [] }],
    inspections: [], matches: [], permissions: { canApprove: false, canReceive: true, canMatch: false },
  },
  '/api/enterprise/settlements': {
    payments: [{ id: 'pay', direction: 'receive', partyName: 'پخش نمونه', dateIso: '2026-12-22', method: 'bank_transfer', totalAmountRial: 10, allocatedAmountRial: 0, unallocatedAmountRial: 10, status: 'reversed', notes: '' }],
    openInvoices: [], canReverse: false,
  },
  '/api/enterprise/sales-logistics': { orders: [], reservations: [], deliveries: [], permissions: { canCreateOrder: true, canDispatch: true, canReturnDelivery: true } },
  '/api/enterprise/treasury': { accounts: [{ id: 'acc', label: 'جاری', accountType: 'bank', bankName: '', openingBalanceRial: 0, active: true }], statements: [], candidates: [], summary: {} },
  '/api/enterprise/support': {
    tickets: [{ id: 't', number: 'TK-1', partyId: null, partyName: '', category: 'complaint', priority: 'high', status: 'in_progress', subject: 'تأخیر', description: '', slaDueIso: null, resolutionNote: '', createdAtIso: '' }],
    returns: [{ id: 'r', number: 'RET-1', partyName: 'مشتری', reason: 'خرابی', status: 'quarantined', totalReturnRial: 0, lines: [], createdAtIso: '' }],
  },
};

function show(tab: 'sales' | 'procurement' | 'settlements' | 'treasury' | 'support') {
  const sent: Array<{ url: string; body: any }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') sent.push({ url, body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify(answers[url] ?? {}), { status: 200, headers: { 'content-type': 'application/json' } });
  }));
  render(
    <I18nContext.Provider value={buildI18nValue('fa', 'toman')}>
      <EnterpriseOpsView workspace={workspace} authToken="t" initialTab={tab} onRefreshWorkspace={async () => undefined} />
    </I18nContext.Provider>
  );
  return sent;
}
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const body = async (sent: Array<{ url: string; body: any }>) => {
  await waitFor(() => expect(sent).toHaveLength(1));
  return sent[0].body;
};

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('STK-28: money in the operations centre is typed in toman and sent in rial', () => {
  it('purchase request', async () => {
    const sent = show('procurement');
    await screen.findByText('PR-1001');
    type('تعداد', '۵');
    type('قیمت واحد برآوردی (تومان)', '۱۰۰۰');
    // The first of the list is not what somebody asked for (FIN-14).
    press('ثبت درخواست خرید');
    expect(await screen.findByText('کالای درخواست را انتخاب کنید.')).toBeTruthy();
    expect(sent.filter((s) => s.url.includes('requisitions'))).toEqual([]);
    fireEvent.change(screen.getByLabelText('کالای درخواست خرید'), { target: { value: 'prd' } });
    press('ثبت درخواست خرید');
    expect((await body(sent)).lines).toEqual([{ productId: 'prd', qty: 5, unitPriceRial: 10_000 }]);
  });

  it('STK-29: a goods receipt asks for quantities only; the cost is on the order', async () => {
    const sent = show('procurement');
    await screen.findByText('PO-1001');
    press('ثبت رسید');
    await screen.findByRole('dialog');
    expect(screen.queryByLabelText(/بهای واحد/)).toBeNull();
    type('سالم', '2');
    press('ثبت نهایی رسید کالا');
    expect((await body(sent)).lines).toEqual([{ productId: 'prd', acceptedQty: 2, quarantinedQty: 0, damagedQty: 0 }]);
  });

  it('a receipt quantity that cannot be read is not posted as another number', async () => {
    const sent = show('procurement');
    await screen.findByText('PO-1001');
    press('ثبت رسید');
    await screen.findByRole('dialog');
    type('سالم', '2.5');
    press('ثبت نهایی رسید کالا');
    expect((await screen.findByRole('alert')).textContent).toContain('عدد صحیح');
    expect(sent).toHaveLength(0);
  });

  it('mixed settlement', async () => {
    const sent = show('settlements');
    await screen.findByText('پخش نمونه', { selector: 'span' });
    fireEvent.change(screen.getByLabelText('طرف‌حساب تسویه'), { target: { value: screen.getByRole<HTMLOptionElement>('option', { name: 'پخش نمونه' }).value } });
    type('نقد (تومان)', '1000');
    type('بانکی (تومان)', '۲٬۰۰۰');
    press('ثبت سند تسویه');
    expect((await body(sent)).instruments).toEqual([{ kind: 'cash', amountRial: 10_000 }, { kind: 'bank_transfer', amountRial: 20_000 }]);
  });

  it('sales order', async () => {
    const sent = show('sales');
    press('ثبت سفارش جدید');
    const dialog = within(await screen.findByRole('dialog'));
    fireEvent.change(dialog.getByLabelText('مشتری'), { target: { value: dialog.getByRole<HTMLOptionElement>('option', { name: 'پخش نمونه' }).value } });
    fireEvent.change(dialog.getByLabelText('کالا'), { target: { value: 'prd' } });
    type('تعداد', '3');
    type('قیمت واحد (تومان)', '1000');
    fireEvent.click(dialog.getAllByRole('button').find((b) => /^ثبت پیش‌نویس سفارش/.test(b.textContent ?? ''))!);
    expect((await body(sent)).lines).toEqual([{ productId: 'prd', qty: 3, unitPriceRial: 10_000 }]);
  });

  it('bank account and bank statement line', async () => {
    const sent = show('treasury');
    await screen.findByRole('option', { name: 'جاری' });
    type('مبلغ (تومان)', '1000');
    fireEvent.click(screen.getAllByRole('button').find((b) => /افزودن ردیف/.test(b.textContent ?? ''))!);
    expect((await body(sent)).rows[0].amountRial).toBe(10_000);
    for (const unreadable of ['-1000', 'هزار']) {
      type('مانده اول‌دوره (تومان)', unreadable);
      press('ثبت حساب');
      expect(document.activeElement).toBe(screen.getByLabelText('مانده اول‌دوره (تومان)'));
    }
    expect(sent).toHaveLength(1);
    type('مانده اول‌دوره (تومان)', '1000');
    press('ثبت حساب');
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].body.openingBalanceRial).toBe(10_000);
  });
});

describe('STK-28: statuses are read in Persian', () => {
  it('purchase requests, orders, receipts, settlements and support', async () => {
    const text = () => document.body.textContent ?? '';
    const codes = /pending_approval|converted|partially_received|qc_pending|bank_transfer|reversed|in_progress|quarantined|\bhigh\b|ریال/;
    show('procurement');
    await screen.findByText('PO-1001');
    for (const word of ['منتظر تأیید', 'سفارش شد', 'بخشی رسیده', 'منتظر کنترل کیفیت']) expect(text()).toContain(word);
    expect(text()).not.toMatch(codes);
    cleanup();
    show('settlements');
    await screen.findByText('پخش نمونه', { selector: 'span' });
    expect(text()).toContain('برگردان‌شده');
    expect(text()).toContain('انتقال بانکی');
    expect(text()).not.toMatch(codes);
    cleanup();
    show('support');
    await screen.findByText('TK-1');
    expect(text()).toContain('در حال بررسی');
    expect(text()).not.toMatch(codes);
  });
});
