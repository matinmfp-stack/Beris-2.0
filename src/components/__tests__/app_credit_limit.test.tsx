// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { addDaysIso, todayIsoDate } from '../../engine/jalali.ts';
import { appSnapshot, jsonResponse, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: {
    onCreateAction: (kind: 'sale') => void;
    onSelectPillar: (pillar: string, subTarget?: string) => void;
    children?: ReactNode;
  }) => (
    <div>
      <button type="button" onClick={() => props.onCreateAction('sale')}>new sale</button>
      <button type="button" onClick={() => props.onSelectPillar('work_center', 'inbox')}>inbox</button>
      <button type="button" onClick={() => props.onSelectPillar('work_center', 'approvals')}>approvals</button>
      <button type="button" onClick={() => props.onSelectPillar('business_space', 'sales')}>sales</button>
      {props.children}
    </div>
  ),
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

const today = todayIsoDate();
const draft = {
  id: 'inv_9', businessId: 'biz_1', number: 'DRAFT-9', type: 'sale', docKind: 'invoice', status: 'draft', partyId: 'p_1', partyName: 'امید',
  issueDateIso: today, dueDateIso: addDaysIso(today, 30), createdAt: `${today}T08:00:00Z`, createdBy: 'usr_2', version: 1,
  lines: [{ productId: 'prd_1', description: 'چای', qty: 1, unit: 'بسته', unitPriceRial: 9_000_000, grossRial: 9_000_000, discountRial: 0, netRial: 9_000_000 }],
  grossTotalRial: 9_000_000, invoiceDiscountRial: 0, taxTotalRial: 0, grandTotalRial: 9_000_000,
  paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, paidTotalRial: 0, remainingCreditRial: 9_000_000, notes: '',
};
const approval = {
  id: 'approval:draft_invoice:inv_9', kind: 'approval', sourceModule: 'فروش', sourceRecordId: 'inv_9', title: 'تأیید فاکتور DRAFT-9',
  shortDescription: '', currentOwnerName: 'مالک', senderName: 'فروشنده', priority: 'medium', priorityScore: 50, priorityReasonFa: '',
  createdAtIso: `${today}T08:00:00Z`, statusLabelFa: 'منتظر تأیید', statusKey: 'pending', needsAction: true, allowedActions: ['approve'],
  sensitivity: 'normal', orgScope: 'کل', sla: { status: 'on_track', labelFa: '', isEstimate: false, timezone: 'Asia/Tehran' },
  approval: {
    id: 'draft_invoice:inv_9', domainKind: 'draft_invoice', entityId: 'inv_9', title: 'تأیید فاکتور DRAFT-9', requesterName: 'فروشنده',
    whyAssignedFa: '', amountRial: 9_000_000, impactSummaryFa: '', policyCompatible: true, policyNoteFa: '', hasDiscrepancy: false,
    onApproveEffectFa: '', onRejectEffectFa: '', canApprove: true, canReject: true, canRequestChanges: true, documentStage: 'pending_approval',
  },
};
const MESSAGE = 'با این فاکتور بدهی «امید» از سقف نسیه بالاتر می‌رود.';

/** A customer who owes 4 million with a limit of 5 million. The server asks exactly as the real one does. */
function start(owedRial = 4_000_000, limitRial = 5_000_000) {
  const posts: Array<{ url: string; body: Record<string, unknown>; key?: string }> = [];
  const workspace = appSnapshot({
    parties: [{ id: 'p_1', businessId: 'biz_1', name: 'امید', type: 'customer', creditLimitRial: limitRial }],
    products: [{ id: 'prd_1', businessId: 'biz_1', sku: 'S1', name: 'چای', unit: 'بسته', unitPriceRial: 9_000_000, costPriceRial: 1000, stockQty: 100, minStockThreshold: 0 }],
    invoices: [draft],
    journalEntries: [
      {
        id: 'j_1', businessId: 'biz_1', dateIso: today, description: 'مانده', referenceType: 'opening', referenceId: 'o_1', createdAt: today,
        lines: [
          { accountCode: '1100', accountName: 'دریافتنی', debitRial: owedRial, creditRial: 0, partyId: 'p_1' },
          { accountCode: '3000', accountName: 'سرمایه', debitRial: 0, creditRial: owedRial },
        ],
      },
    ],
  });
  stubAppServer(workspace, (url, init) => {
    if (init?.method === 'POST' && (url === '/api/invoices' || url.endsWith('/confirm') || url.endsWith('/approvals/decision'))) {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      posts.push({ url, body, key: (init.headers as Record<string, string>)['Idempotency-Key'] });
      if (body.acceptOverCredit !== true) return jsonResponse({ error: MESSAGE, overCredit: { overByRial: 8_000_000 } }, 409);
      return { ok: true, statusMessage: 'ثبت شد', invoice: { id: 'inv_9', number: 'F-1', status: 'confirmed', type: 'sale', grandTotalRial: 9_000_000 } };
    }
    if (url.includes('sla')) return { pods: [], totalOverdue: 0 };
    if (url.startsWith('/api/work-center/inbox')) {
      return { items: [approval], total: 1, page: 1, pageSize: 8, counts: {}, sourceErrors: [], workPods: [], users: [], warehouses: [], workload: [], generatedAtIso: today, roleId: 'admin', withinShift: true, shiftLabel: '' };
    }
    return undefined;
  });
  render(<App />);
  return posts;
}
const question = () => screen.findByRole('alertdialog');
const answer = async (name: string) => fireEvent.click(within(await question()).getByRole('button', { name }));
const YES = 'با همین وضع ثبت شود';
const NO = 'انصراف و بررسی دوباره';

describe('WRK-06: the person who posts a sale on credit sees what the customer owes and may owe', () => {
  it('shows it in the sale form while it is written, and asks before it is posted above the limit', async () => {
    const posts = start();
    fireEvent.click(await screen.findByRole('button', { name: 'new sale' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'مشتری' }), { target: { value: 'امید' } });
    fireEvent.mouseDown(screen.getByRole('option', { name: /امید/ }));
    // what they owe is said before a single row is written
    expect((await screen.findByRole('note', { name: 'اعتبار مشتری' })).textContent).toContain('بدهی ۴۰۰٬۰۰۰ تومان');
    const find = screen.getByRole('combobox', { name: 'جست‌وجوی کالا' });
    fireEvent.change(find, { target: { value: 'چای' } });
    fireEvent.keyDown(find, { key: 'Enter' });
    const line = await screen.findByRole('note', { name: 'اعتبار مشتری' });
    expect(line.textContent).toContain('۴۰۰٬۰۰۰');
    expect(line.textContent).toContain('۵۰۰٬۰۰۰');
    expect(line.textContent).toContain('۸۰۰٬۰۰۰ تومان بالاتر از سقف');
    const post = () => screen.getByRole('button', { name: 'ثبت فاکتور' }) as HTMLButtonElement;
    fireEvent.click(post());
    expect((await question()).textContent).toContain(MESSAGE);
    await answer(NO);
    await waitFor(() => expect(post().disabled).toBe(false));
    expect(posts).toHaveLength(1);
    fireEvent.click(post());
    await answer(YES);
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(posts.map((p) => p.body.acceptOverCredit)).toEqual([undefined, undefined, true]);
    // the same invoice sent again is the same request to the server; the one with the yes is another
    expect(posts[0].key).toMatch(/^idem_wc_/);
    expect(posts[1].key).toBe(posts[0].key);
    expect(posts[2].key).not.toBe(posts[0].key);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'ثبت فاکتور' })).toBeNull());
  }, 30000);

  it('says it in the work centre beside the button, and sends the approval again only after a yes', async () => {
    const posts = start();
    fireEvent.click(await screen.findByRole('button', { name: 'inbox' }));
    fireEvent.click((await screen.findAllByText('تأیید فاکتور DRAFT-9'))[0]);
    const line = await screen.findByRole('note', { name: 'اعتبار مشتری' });
    expect(line.textContent).toContain('۸۰۰٬۰۰۰ تومان بالاتر از سقف');
    fireEvent.click(screen.getByRole('button', { name: 'تأیید نهایی' }));
    await answer(YES);
    await waitFor(() => expect(posts.map((p) => [p.url, p.body.acceptOverCredit])).toEqual([
      ['/api/work-center/approvals/decision', undefined],
      ['/api/work-center/approvals/decision', true],
    ]));
  }, 30000);

  it('asks as well when a draft is posted straight from the sales list', async () => {
    const posts = start();
    fireEvent.click(await screen.findByRole('button', { name: 'sales' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تأیید و ثبت' }));
    await answer(YES);
    await waitFor(() => expect(posts.map((p) => p.body.acceptOverCredit)).toEqual([undefined, true]));
  }, 30000);

  it('keeps the review open in the approvals when the person goes back or the server refuses', async () => {
    const posts = start();
    fireEvent.click(await screen.findByRole('button', { name: 'approvals' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تأیید و ثبت' }));
    const sheet = await screen.findByRole('dialog');
    fireEvent.click(within(sheet).getByRole('button', { name: 'تأیید و ثبت قطعی' }));
    await answer(NO);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(within(screen.getByRole('dialog')).getByRole('note', { name: 'اعتبار مشتری' })).toBeTruthy();
    expect(posts).toHaveLength(1);
  }, 30000);

  it('says plainly when no limit was set, and raises no alarm', async () => {
    start(4_000_000, 0);
    fireEvent.click(await screen.findByRole('button', { name: 'inbox' }));
    fireEvent.click((await screen.findAllByText('تأیید فاکتور DRAFT-9'))[0]);
    const line = await screen.findByRole('note', { name: 'اعتبار مشتری' });
    expect(line.textContent).toContain('سقف نسیه ثبت نشده');
    expect(line.textContent).not.toContain('بالاتر از سقف');
  }, 30000);
});
