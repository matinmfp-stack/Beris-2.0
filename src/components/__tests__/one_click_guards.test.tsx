// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { CheckRecord, InvoiceRecord, Party, Product } from '../../engine/types.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { AccountantView } from '../AccountantView.tsx';
import { ChecksView } from '../ChecksView.tsx';
import { EnterpriseOpsView } from '../enterprise/EnterpriseOpsView.tsx';
import { DetailPanel } from '../ModalsAndPanels.tsx';
import { PartiesView } from '../PartiesView.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { ApprovalInboxView } from '../ApprovalInboxView.tsx';
import { TodayPulseView } from '../TodayPulseView.tsx';
import { appSnapshot, jsonResponse } from './appTestKit.tsx';

const product = {
  id: 'prd_1',
  businessId: 'biz_1',
  sku: 'S-1',
  name: 'چای',
  unit: 'بسته',
  unitPriceRial: 100_000,
  costPriceRial: 80_000,
  stockQty: 20,
  minStockThreshold: 2,
} as Product;
const supplierLink = {
  id: 'link_1',
  productId: 'prd_1',
  supplierId: 'sup_1',
  supplierName: 'پخش البرز',
  lastQuotedPriceRial: 70_000,
  minOrderQty: 1,
  leadTimeDays: 2,
  paymentTermsDays: 30,
  isPrimary: true,
};
const party = (id: string, name: string, phone = '09120000000') =>
  ({ id, businessId: 'biz_1', name, type: 'customer', phone, creditLimitRial: 0, createdAt: '2026-01-01' }) as Party;
const cheque = (over: Partial<CheckRecord> = {}) =>
  ({
    id: 'chk_1',
    businessId: 'biz_1',
    direction: 'receivable',
    status: 'in_flow',
    partyId: 'p_1',
    partyName: 'فروشگاه امید',
    amountRial: 5_000_000,
    sayadId: '1234567890123456',
    serialNumber: '100',
    bankName: 'ملت',
    dueDateIso: '2027-06-01',
    ...over,
  }) as CheckRecord;
const workspaceWith = (over: Record<string, unknown> = {}) => appSnapshot(over) as unknown as WorkspaceSnapshot;

/** A save that stays in flight until the test lets it finish. */
function pendingSave() {
  let finish!: () => void;
  let fail!: (error: Error) => void;
  const promise = new Promise<void>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });
  return { save: vi.fn(() => promise), finish, fail };
}
const clickTwice = (element: HTMLElement) => {
  fireEvent.click(element);
  fireEvent.click(element);
};

beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({}))));
afterEach(() => {
  window.localStorage.clear();
  cleanup();
  vi.unstubAllGlobals();
});

describe('stock buttons', () => {
  const catalogue = (over: Partial<Parameters<typeof ProductCatalogView>[0]> = {}) => (
    <ProductCatalogView
      // A person who works with purchase prices: the one who is offered the supplier buttons.
      workspace={workspaceWith({ products: [product], productSuppliers: [supplierLink], authContext: { active: true, businessId: 'biz_1', userId: 'usr_1', permissions: [], scopes: { costPriceAllowed: true, customerScope: 'all' } } })}
      searchQuery=""
      onOrderRestock={vi.fn()}
      onAddProduct={vi.fn()}
      onEditProduct={vi.fn()}
      onAdjustStock={vi.fn(async () => {})}
      onGenerateLowStockDraft={vi.fn(async () => {})}
      onSaveSupplierLink={vi.fn(async () => {})}
      onDeleteSupplierLink={vi.fn(async () => {})}
      {...over}
    />
  );

  it('turn a double click on +1 in the sheet beside the list into one adjustment', async () => {
    const { save, finish } = pendingSave();
    // The sheet of the chosen product is drawn where there is room for it.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    render(catalogue({ onAdjustStock: save }));
    clickTwice(screen.getByRole('button', { name: 'افزایش موجودی چای' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    // The next deliberate click works again.
    fireEvent.click(screen.getByRole('button', { name: 'افزایش موجودی چای' }));
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('turn a double click on the product page into one adjustment, and say when it fails', async () => {
    const { save, fail } = pendingSave();
    render(catalogue({ onAdjustStock: save, initialSelectedProductId: 'prd_1' }));
    clickTwice(screen.getByRole('button', { name: 'کاهش موجودی چای' }));
    fireEvent.click(screen.getByRole('button', { name: 'افزایش موجودی چای' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => fail(new Error('انبار مشخص نیست')));
    expect(screen.getByRole('alert').textContent).toContain('انبار مشخص نیست');
  });

  it('ask for order drafts of low goods once, and say when that fails (STK-16)', async () => {
    const { save, finish } = pendingSave();
    const view = (onGenerateLowStockDraft: () => Promise<void>) =>
      render(
        <ProductCatalogView
          workspace={workspaceWith({ products: [{ ...product, stockQty: 0, minStockThreshold: 5 }] })}
          searchQuery=""
          onOrderRestock={vi.fn()} onAddProduct={vi.fn()} onEditProduct={vi.fn()} onAdjustStock={vi.fn(async () => {})}
          onGenerateLowStockDraft={onGenerateLowStockDraft}
          onSaveSupplierLink={vi.fn(async () => {})} onDeleteSupplierLink={vi.fn(async () => {})}
        />
      );
    // The drafts are made from the list of what ran low.
    const seeLow = () => fireEvent.click(screen.getByRole('button', { name: /^کم‌موجود/ }));
    const first = view(save as unknown as () => Promise<void>);
    seeLow();
    const button = screen.getByRole('button', { name: 'ساخت پیش‌نویس سفارش خرید' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    first.unmount();
    view(async () => { throw new Error('اجازهٔ این کار را ندارید.'); });
    seeLow();
    fireEvent.click(screen.getByRole('button', { name: 'ساخت پیش‌نویس سفارش خرید' }));
    expect((await screen.findByRole('alert')).textContent).toContain('اجازهٔ این کار را ندارید.');
  });

  it('remove a supplier link once', async () => {
    const { save, finish } = pendingSave();
    render(catalogue({ onDeleteSupplierLink: save, initialSelectedProductId: 'prd_1' }));
    clickTwice(screen.getByRole('button', { name: 'حذف تأمین‌کننده پخش البرز' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});

describe('clearing a cheque', () => {
  const list = (onChangeStatus: () => Promise<void>, onSelectCheck = vi.fn(), over: Partial<CheckRecord> = {}) => (
    <ChecksView
      checks={[cheque(over)]}
      parties={[party('p_1', 'فروشگاه امید')]}
      searchQuery=""
      onSelectCheck={onSelectCheck}
      onChangeStatus={onChangeStatus}
      onSendReminder={vi.fn(async () => {})}
      onOpenNewCheck={vi.fn()}
      onScanCheckPhoto={vi.fn(async () => {})}
    />
  );

  it('asks first, then saves once', async () => {
    const { save, finish } = pendingSave();
    const onSelect = vi.fn();
    render(list(save, onSelect));
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'بله، وصول شد' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('chk_1', 'cleared');
    expect(onSelect).not.toHaveBeenCalled();
    await act(async () => finish());
  });

  it('can be backed out of, and a refusal is shown', async () => {
    const save = vi.fn(async () => {
      throw new Error('دوره مالی قفل است');
    });
    render(list(save));
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    fireEvent.click(screen.getByRole('button', { name: 'انصراف' }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    fireEvent.click(screen.getByRole('button', { name: 'بله، وصول شد' }));
    expect((await screen.findByRole('alert')).textContent).toContain('دوره مالی قفل است');
  });

  it('says the money leaves the account for a cheque the business issued', () => {
    render(list(vi.fn(async () => {}), vi.fn(), { direction: 'payable' }));
    fireEvent.click(screen.getByRole('button', { name: 'وصول شد' }));
    expect(screen.getByText(/از حساب بانک شما کم می‌شود/)).toBeTruthy();
  });

  it('asks in the side panel too, and the other steps are guarded there', async () => {
    const { save, finish } = pendingSave();
    render(
      <DetailPanel
        item={{ kind: 'check', check: cheque() }}
        parties={[party('p_1', 'فروشگاه امید')]}
        checks={[cheque()]}
        onClose={vi.fn()}
        onChangeCheckStatus={save}
        onSendReminder={vi.fn(async () => {})}
        onConfirmDraft={vi.fn(async () => {})}
        onReverseInvoice={vi.fn(async () => {})}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: /تأیید وصول شدن چک/ }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'خواباندن چک به بانک' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});

describe('steps that are hard to undo', () => {
  it('period lock asks before locking and before unlocking', async () => {
    const { save, finish } = pendingSave();
    const { rerender } = render(<AccountantView workspace={workspaceWith()} onUpdatePeriodLock={save} />);
    fireEvent.click(screen.getByRole('button', { name: 'نمایش جزئیات بیشتر' }));
    fireEvent.click(screen.getByRole('button', { name: 'قفل دوره تا این تاریخ' }));
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'بله، قفل شود' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());

    const locked = workspaceWith();
    locked.business = { ...locked.business, settings: { ...locked.business.settings, lockedUntilIso: '2026-12-01' } };
    const unlock = vi.fn(async () => {});
    rerender(<AccountantView workspace={locked} onUpdatePeriodLock={unlock} />);
    fireEvent.click(screen.getByRole('button', { name: 'باز کردن قفل' }));
    expect(unlock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'بله، باز شود' }));
    await waitFor(() => expect(unlock).toHaveBeenCalledWith(null));
  });

  it('SAL-03: party merge shows what moves, and the person chooses which file stays', async () => {
    const { save, finish } = pendingSave();
    const onPreviewMerge = vi.fn(async () => ({
      suggestedPrimaryId: 'p_2',
      files: [
        { id: 'p_1', name: 'فروشگاه امید', createdAt: '2026-12-01', documents: [] },
        { id: 'p_2', name: 'فروشگاه اميد', createdAt: '2026-01-01', documents: [{ kindFa: 'فاکتور', count: 8 }, { kindFa: 'قول پرداخت', count: 1 }] },
      ],
    }));
    render(
      <PartiesView
        parties={[party('p_1', 'فروشگاه امید'), party('p_2', 'فروشگاه اميد')]}
        invoices={[]}
        checks={[]}
        journalEntries={[]}
        messages={[]}
        paymentPromises={[]}
        searchQuery=""
        onInspectTrace={vi.fn()}
        onOpenNewParty={vi.fn()}
        onOpenSettlement={vi.fn()}
        onSendMessage={vi.fn(async () => {})}
        onPreviewMerge={onPreviewMerge}
        onMergeDuplicate={save}
      />
    );
    // The pairs that may be one party wait behind a quiet line above the list.
    fireEvent.click(screen.getByRole('button', { name: 'دیدن' }));
    fireEvent.click(screen.getByRole('button', { name: 'ادغام در یک پرونده' }));
    const fuller = (await screen.findByRole('radio', { name: /فروشگاه اميد.*۸ فاکتور، ۱ قول پرداخت/ })) as HTMLInputElement;
    expect(onPreviewMerge).toHaveBeenCalledWith('p_1', 'p_2');
    expect(fuller.checked).toBe(true);
    expect(screen.getByText(/سندی برای جابه‌جایی ندارد/)).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /فروشگاه امید/ }));
    expect(screen.getByText(/۸ فاکتور، ۱ قول پرداخت از «فروشگاه اميد» به «فروشگاه امید» می‌رود/)).toBeTruthy();
    expect(save).not.toHaveBeenCalled();
    clickTwice(screen.getByRole('button', { name: 'بله، ادغام شود' }));
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith('p_1', 'p_2');
    await act(async () => finish());
  });

  it('settlement reversal asks first, and asks why (FIN-43)', async () => {
    const calls: string[] = [];
    let sent: unknown;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push(url);
        if (url.includes('/reverse')) sent = JSON.parse(String(init?.body));
        return jsonResponse({
          payments: [
            { id: 'st_1', partyName: 'فروشگاه امید', direction: 'receive', method: 'cash', totalAmountRial: 10, unallocatedAmountRial: 0, status: 'posted', dateIso: '2026-12-01' },
          ],
          openInvoices: [],
          canReverse: true,
          orders: [],
          deliveries: [],
          permissions: {},
        });
      })
    );
    render(<EnterpriseOpsView workspace={workspaceWith()} authToken="t" initialTab="settlements" />);
    fireEvent.click(await screen.findByRole('button', { name: 'برگرداندن دریافت از فروشگاه امید' }));
    fireEvent.click(screen.getByRole('button', { name: 'بله، برگردانده شود' }));
    expect(screen.getByRole('alert').textContent).toContain('دلیل');
    expect(calls.some((url) => url.includes('/reverse'))).toBe(false);
    fireEvent.change(screen.getByLabelText('دلیل'), { target: { value: 'دو بار ثبت شد' } });
    clickTwice(screen.getByRole('button', { name: 'بله، برگردانده شود' }));
    await waitFor(() => expect(calls.filter((url) => url.includes('/st_1/reverse'))).toHaveLength(1));
    expect(sent).toMatchObject({ reason: 'دو بار ثبت شد' });
  });
});

const draftSale = {
  id: 'inv_1', number: 'F-1', type: 'sale', status: 'draft', partyId: 'p_1', partyName: 'فروشگاه امید',
  issueDateIso: '2026-12-20', dueDateIso: '2026-12-20', grandTotalRial: 1_000_000, lines: [],
} as unknown as InvoiceRecord;
const withDraft = () => workspaceWith({ invoices: [draftSale], parties: [party('p_1', 'فروشگاه امید')] });

describe('WRK-13: a draft is deleted after a question', () => {
  const today = (save: () => Promise<void>) => (
    <TodayPulseView
      workspace={withDraft()} userName="مالک" activeRoleId="admin" uiMode="pro" showBriefing={false}
      onOpenPillar={vi.fn()} onOpenQuickScan={vi.fn()} onOpenNewSale={vi.fn()} onOpenAdvisor={vi.fn()}
      onConfirmDraft={vi.fn()} onDiscardDraft={save} onInspectTrace={vi.fn()} onSelectInvoice={vi.fn()}
    />
  );
  const approvals = (save: () => Promise<void>) => (
    <ApprovalInboxView
      workspace={withDraft()} activeRoleId="admin" recentApprovalTimestampsMs={[]}
      onConfirmDraft={vi.fn()} onDiscardDraft={save} onTransitionHandoff={vi.fn()} onOpenOcrReview={vi.fn()}
      onOpenPods={vi.fn()} onOpenChecks={vi.fn()} onInspectTrace={vi.fn()}
    />
  );

  it.each([['Today', today], ['the approval inbox', approvals]] as const)('on %s: names the draft, and a double click sends one request', async (_name, page) => {
    const { save, finish } = pendingSave();
    render(page(save));
    fireEvent.click(screen.getByRole('button', { name: 'حذف' }));
    expect(save).not.toHaveBeenCalled();
    const question = screen.getByRole('group', { name: /F-1.*فروشگاه امید.*حذف شود/ });
    fireEvent.click(within(question).getByRole('button', { name: 'انصراف' }));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'حذف' }));
    clickTwice(screen.getByRole('button', { name: 'بله، حذف شود' }));
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
  });
});
