// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { HrAndAssetsView } from '../HrAndAssetsView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

const supplier = { id: 'p_1', businessId: 'biz_1', name: 'فروشگاه تجهیزات', type: 'supplier', phone: '', creditLimitRial: 0, createdAt: '2026-01-01' };
const asset = (over: object = {}) => ({ id: 'a1', businessId: 'biz_1', assetCode: 'AST-101', name: 'یخچال', category: 'تجهیزات', purchaseDateIso: '2026-01-01', purchaseCostRial: 450_000_000, usefulLifeMonths: 60, salvageValueRial: 0, status: 'active', createdAt: '2026-01-01', inLedger: true, ...over });
const loan = (over: object = {}) => ({ id: 'l1', businessId: 'biz_1', lenderName: 'بانک نمونه', principalRial: 1_000_000_000, monthlyInstallmentRial: 65_000_000, remainingInstallments: 18, nextDueDateIso: '2027-02-19', createdAt: '2026-01-01', inLedger: true, balanceRial: 900_000_000, ...over });

const sent: Array<{ url: string; body: Record<string, unknown>; key: string }> = [];
const onToast = vi.fn();
const page = (over: Record<string, unknown> = {}) => (
  <HrAndAssetsView
    workspace={appSnapshot({ enabledModules: ['hr_payroll', 'fixed_assets'], parties: [supplier], ...over }) as unknown as WorkspaceSnapshot}
    token="t"
    onRefreshWorkspace={async () => {}}
    onToast={onToast}
  />
);
const openAssets = (over: Record<string, unknown> = {}) => {
  render(page(over));
  fireEvent.click(screen.getByRole('button', { name: /دارایی ثابت و وام/ }));
};
const form = (name: string) => within(screen.getByRole('form', { name }));
const type = (box: ReturnType<typeof within>, label: RegExp | string, value: string) => fireEvent.change(box.getByLabelText(label), { target: { value } });

beforeEach(() => {
  sent.length = 0;
  onToast.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), key: (init.headers as Record<string, string>)['Idempotency-Key'] });
    return jsonResponse({ ok: true });
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('asset, loan and employee forms', () => {
  it('FIN-37: every number starts empty and has a label', () => {
    render(page());
    for (const label of [/حقوق پایه/, /مساعده/]) expect((form('ثبت همکار جدید').getByLabelText(label) as HTMLInputElement).value).toBe('');
    fireEvent.click(screen.getByRole('button', { name: /دارایی ثابت و وام/ }));
    for (const label of [/بهای خرید/, /عمر مفید/, /ارزش اسقاط/, /پرداخت از/]) expect((form('ثبت دارایی ثابت').getByLabelText(label) as HTMLInputElement).value).toBe('');
    for (const label of [/اصل وام/, /مبلغ هر قسط/, /اقساط باقی‌مانده/, 'سررسید قسط بعدی', /پول وام/]) expect((form('ثبت وام').getByLabelText(label) as HTMLInputElement).value).toBe('');
  });

  it('FIN-37: a name alone saves nothing and says what is missing', async () => {
    openAssets();
    type(form('ثبت وام'), 'نام بانک یا وام‌دهنده', 'بانک نمونه');
    fireEvent.click(form('ثبت وام').getByRole('button', { name: 'ثبت وام' }));
    expect(form('ثبت وام').getByRole('alert').textContent).toContain('اصل وام');
    type(form('ثبت دارایی ثابت'), 'نام دارایی', 'یخچال');
    fireEvent.click(form('ثبت دارایی ثابت').getByRole('button', { name: 'ثبت دارایی ثابت' }));
    expect(form('ثبت دارایی ثابت').getByRole('alert').textContent).toContain('بهای خرید');
    expect(sent).toEqual([]);
  });

  it('FIN-36: an asset says what paid for it, and an unpaid one names the seller', async () => {
    openAssets();
    const box = form('ثبت دارایی ثابت');
    type(box, 'نام دارایی', 'یخچال');
    type(box, /بهای خرید/, '۴۵٬۰۰۰٬۰۰۰');
    type(box, /عمر مفید/, '۶۰');
    type(box, /پرداخت از/, 'supplier');
    fireEvent.click(box.getByRole('button', { name: 'ثبت دارایی ثابت' }));
    expect(box.getByRole('alert').textContent).toContain('فروشنده');
    type(box, /^فروشنده/, 'p_1');
    fireEvent.click(box.getByRole('button', { name: 'ثبت دارایی ثابت' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ url: '/api/assets', body: { name: 'یخچال', purchaseCostRial: 450_000_000, usefulLifeMonths: 60, salvageValueRial: 0, paymentSource: 'supplier', supplierPartyId: 'p_1' } });
    expect(sent[0].key).toBeTruthy();
  });

  it('FIN-37: a decimal or negative amount is refused instead of changed', () => {
    openAssets();
    const box = form('ثبت دارایی ثابت');
    type(box, 'نام دارایی', 'یخچال');
    type(box, /عمر مفید/, '60');
    type(box, /پرداخت از/, 'cash');
    for (const bad of ['12.5', '-125', '12abc']) {
      type(box, /بهای خرید/, bad);
      fireEvent.click(box.getByRole('button', { name: 'ثبت دارایی ثابت' }));
      expect(box.getByRole('alert').textContent, bad).toContain('بهای خرید');
    }
    expect(sent).toEqual([]);
  });

  it('FIN-36: a loan taken before asks for what is still owed', async () => {
    openAssets();
    const box = form('ثبت وام');
    type(box, 'نام بانک یا وام‌دهنده', 'بانک نمونه');
    type(box, /^اصل وام/, '100000000');
    type(box, /مبلغ هر قسط/, '6500000');
    type(box, /اقساط باقی‌مانده/, '18');
    type(box, 'سررسید قسط بعدی', '۱۴۰۵/۱۱/۳۰');
    expect(box.queryByLabelText(/ماندهٔ اصل وام/)).toBeNull();
    type(box, /پول وام/, 'existing');
    type(box, /ماندهٔ اصل وام/, '90000000');
    fireEvent.click(box.getByRole('button', { name: 'ثبت وام' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0].body).toMatchObject({ principalRial: 1_000_000_000, source: 'existing', balanceRial: 900_000_000, remainingInstallments: 18, nextDueDateIso: '2027-02-19' });
  });

  it('FIN-36: an old row says it is not on the books and is posted only when asked', async () => {
    openAssets({ fixedAssets: [asset(), asset({ id: 'a2', name: 'میز', inLedger: false })], loans: [loan({ inLedger: false, balanceRial: undefined })] });
    expect(screen.getAllByText('در دفتر ثبت نشده')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'پرداخت قسط' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ثبت «میز» در دفتر' }));
    expect(sent).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'بله، ثبت شود' }));
    await waitFor(() => expect(sent.map((s) => s.url)).toEqual(['/api/assets/a2/opening-entry']));

    fireEvent.click(screen.getByRole('button', { name: 'ثبت وام «بانک نمونه» در دفتر' }));
    const box = form('ثبت ماندهٔ وام بانک نمونه');
    type(box, /ماندهٔ اصل وام/, '18000000');
    fireEvent.click(box.getByRole('button', { name: 'ثبت در دفتر' }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ url: '/api/loans/l1/opening-entry', body: { balanceRial: 180_000_000 } }));
  });

  it('FIN-36: an instalment is split by the person into principal and interest', async () => {
    openAssets({ loans: [loan()] });
    expect(screen.getByText(/ماندهٔ اصل: ۹۰٬۰۰۰٬۰۰۰ تومان/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'پرداخت قسط' }));
    const box = form('پرداخت قسط وام بانک نمونه');
    for (const label of [/سهم اصل وام/, /سود و کارمزد/]) expect((box.getByLabelText(label) as HTMLInputElement).value).toBe('');
    type(box, /سهم اصل وام/, '5000000');
    type(box, /سود و کارمزد/, '1500000');
    type(box, /پرداخت از/, 'bank');
    expect(box.getByText(/جمع قسط: ۶٬۵۰۰٬۰۰۰ تومان/)).toBeTruthy();
    fireEvent.click(box.getByRole('button', { name: 'ثبت قسط' }));
    await waitFor(() => expect(sent.at(-1)).toMatchObject({ url: '/api/loans/l1/payments', body: { principalRial: 50_000_000, interestRial: 15_000_000, source: 'bank', expectedBalanceRial: 900_000_000 } }));
  });

  it('FIN-37: a colleague needs a typed salary', async () => {
    render(page());
    const box = form('ثبت همکار جدید');
    type(box, /نام و نام خانوادگی/, 'مریم رضایی');
    fireEvent.click(box.getByRole('button', { name: 'ثبت همکار' }));
    expect(box.getByRole('alert').textContent).toContain('حقوق پایه');
    expect(sent).toEqual([]);
    type(box, /حقوق پایه/, '۱۵٬۰۰۰٬۰۰۰');
    fireEvent.click(box.getByRole('button', { name: 'ثبت همکار' }));
    await waitFor(() => expect(sent[0]?.body).toMatchObject({ fullName: 'مریم رضایی', baseSalaryRial: 150_000_000, advancesRial: 0 }));
  });
});
