// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TalkContext } from '../../contexts/TalkContext.tsx';
import type { InvoiceRecord, Party, Product } from '../../engine/types.ts';
import type { ConversationSummary, RecordType } from '../../types/conversations.ts';
import type { WorkCenterInboxItem } from '../../types/workCenter.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { InvoicesListView } from '../InvoicesAndInventoryView.tsx';
import { DetailPanel } from '../ModalsAndPanels.tsx';
import { PartiesView } from '../PartiesView.tsx';
import { ProductCatalogView } from '../ProductCatalogView.tsx';
import { WorkCenterDetailPanel } from '../workcenter/WorkCenterDetailPanel.tsx';
import { appSnapshot } from './appTestKit.tsx';

/**
 * Where a person finds the conversation of a record: on the record itself. Each place shows what is
 * new about that record and opens the server's door for it, and for no other.
 */

const followed = (type: RecordType, id: string, unread: number): ConversationSummary => ({
  id: `rc_${type}_${id}`, kind: 'record', spaceId: null, people: [], record: { type, id, label: '', what: '' }, lastSeq: unread, lastReadSeq: 0, unread, mentions: 0,
  lastMessageAtIso: null, mayPost: true,
});
const EVERY = [followed('party', 'c_omid', 2), followed('product', 'p1', 2), followed('invoice', 'inv_1', 2), followed('task', 't1', 2)];

let asked: string[] = [];
const screenIs = (wide: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
const show = (ui: ReactElement, list: ConversationSummary[] = EVERY) =>
  render(<TalkContext.Provider value={{ token: 'tok', myUserId: 'u_me', talk: 't0', list }}>{ui}</TalkContext.Provider>);

beforeEach(() => {
  asked = [];
  // The server in these tests gives nobody a conversation: what is looked at is which door was knocked on.
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
    asked.push(String(url));
    return Promise.resolve(new Response(JSON.stringify({ error: 'گفت‌وگو پیدا نشد.' }), { status: 404, headers: { 'Content-Type': 'application/json' } }));
  }));
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const talkButton = (within_: HTMLElement) => within(within_).getByRole('button', { name: /^گفت‌وگو/ });
const NEW_TWO = '۲ پیام تازه';

const party = (id: string, name: string, over: Partial<Party> = {}): Party =>
  ({ id, businessId: 'b', name, type: 'customer', phone: '', creditLimitRial: 0, organizationType: 'retail', createdAt: '2026-01-01', ...over }) as Party;
const OWNER = { userId: 'u_me', businessId: 'b', active: true, isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'], permissions: [], scopes: {} };
const parties = (over: Record<string, unknown> = {}) => (
  <PartiesView
    {...({
      parties: [party('c_omid', 'سوپر امید'), party('c_negar', 'خواربار نگار')], invoices: [], checks: [], journalEntries: [], messages: [], paymentPromises: [], products: [],
      productSuppliers: [], partyActivities: [], partyBalances: [], authContext: OWNER, searchQuery: '', onInspectTrace: vi.fn(), onOpenNewParty: vi.fn(),
      onOpenSettlement: vi.fn(), onSendMessage: vi.fn(), onEditParty: vi.fn(), ...over,
    } as unknown as Parameters<typeof PartiesView>[0])}
  />
);

const invoice = {
  id: 'inv_1', number: 'F-1', type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'c_omid', partyName: 'سوپر امید', issueDateIso: '2026-12-16',
  dueDateIso: '2026-12-30', grossTotalRial: 1_000_000, invoiceDiscountRial: 0, taxableBaseRial: 1_000_000, taxTotalRial: 0, grandTotalRial: 1_000_000, paidTotalRial: 0,
  remainingCreditRial: 1_000_000, createdBy: 'u_me', createdAt: '2026-12-16T08:00:00Z', lines: [],
  trace: { label: 'فاکتور', details: [], documentIds: [], timestampIso: '' },
} as unknown as InvoiceRecord;

const task = {
  id: 'task:t1', kind: 'task', sourceModule: 'TaskService', sourceRecordId: 't1', title: 'شمارش قفسهٔ سه', shortDescription: '', currentOwnerName: 'رضا',
  senderName: 'علی', priority: 'high', priorityScore: 90, priorityReasonFa: 'اولویت بالا', dueDateIso: '2026-12-10', createdAtIso: '2026-12-08T08:00:00Z',
  statusLabelFa: 'باز', statusKey: 'open', needsAction: true, allowedActions: [], sensitivity: 'normal', orgScope: 'انبار',
  sla: { dueDateIso: '2026-12-10', status: 'on_track', labelFa: 'در مسیر', isEstimate: false, timezone: 'Asia/Tehran' },
  task: {
    id: 't1', businessId: 'b', title: 'شمارش قفسهٔ سه', description: 'شرح', creatorId: 'u1', creatorName: 'علی', assigneeId: 'u2', assigneeName: 'رضا', priority: 'high',
    sensitive: false, dueDateIso: '2026-12-10', status: 'open', dependencyIds: [], attachmentRefs: [], comments: [], history: [],
    createdAtIso: '2026-12-08T08:00:00Z', updatedAtIso: '2026-12-08T08:00:00Z',
  },
} as unknown as WorkCenterInboxItem;

describe('the conversation of a customer or supplier', () => {
  it('is on the card beside the rows', async () => {
    screenIs(true);
    show(parties());
    fireEvent.click(screen.getByRole('button', { name: 'سوپر امید' }));
    const card = screen.getByRole('region', { name: 'برگهٔ مشتری' });
    expect(within(talkButton(card)).getByRole('img', { name: NEW_TWO })).toBeTruthy();
    fireEvent.click(talkButton(card));
    expect(await screen.findByRole('dialog', { name: 'گفت‌وگو دربارهٔ سوپر امید' })).toBeTruthy();
    await waitFor(() => expect(asked).toEqual(['/api/conversations/record/party/c_omid']));
  });

  it('is at the head of their page, and says nothing is new for one nobody wrote about', async () => {
    screenIs(false);
    show(parties());
    fireEvent.click(screen.getByRole('button', { name: 'خواربار نگار' }));
    const head = screen.getByRole('region', { name: 'خواربار نگار' });
    expect(within(talkButton(head)).queryByRole('img')).toBeNull();
    fireEvent.click(talkButton(head));
    expect(await screen.findByRole('dialog', { name: 'گفت‌وگو دربارهٔ خواربار نگار' })).toBeTruthy();
    await waitFor(() => expect(asked).toEqual(['/api/conversations/record/party/c_negar']));
  });
});

describe('the conversation of goods', () => {
  it('is at the top of the page of the product', async () => {
    screenIs(true);
    const workspace = appSnapshot({
      products: [{ id: 'p1', businessId: 'b', sku: 'K-104', name: 'روغن آفتابگردان', unit: 'عدد', category: 'روغن', unitPriceRial: 1_870_000, costPriceRial: 1_500_000, stockQty: 50, minStockThreshold: 10 } as Product],
      authContext: { active: true, businessId: 'biz_1', userId: 'usr_1', permissions: [], scopes: { costPriceAllowed: true, customerScope: 'all' } },
    }) as unknown as WorkspaceSnapshot;
    show(
      <ProductCatalogView
        workspace={workspace}
        searchQuery=""
        onOrderRestock={vi.fn()}
        onAdjustStock={vi.fn(async () => {})}
        onAddProduct={vi.fn()}
        onEditProduct={vi.fn()}
        onGenerateLowStockDraft={vi.fn(async () => {})}
        onSaveSupplierLink={vi.fn(async () => {})}
        onDeleteSupplierLink={vi.fn(async () => {})}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'روغن آفتابگردان' }));
    fireEvent.click(within(screen.getByRole('region', { name: 'برگهٔ کالا' })).getByRole('button', { name: 'همهٔ جزئیات' }));
    expect(screen.getByRole('heading', { level: 2, name: 'روغن آفتابگردان' })).toBeTruthy();
    const button = screen.getByRole('button', { name: /^گفت‌وگو/ });
    expect(within(button).getByRole('img', { name: NEW_TWO })).toBeTruthy();
    fireEvent.click(button);
    expect(await screen.findByRole('dialog', { name: 'گفت‌وگو دربارهٔ روغن آفتابگردان' })).toBeTruthy();
    await waitFor(() => expect(asked).toEqual(['/api/conversations/record/product/p1']));
  });
});

describe('the conversation of an invoice', () => {
  it('is on the sheet of the invoice beside the list', async () => {
    screenIs(true);
    const workspace = {
      invoices: [invoice], parties: [], products: [], batches: [], warehouses: [], checks: [], expenses: [], users: [], business: { name: 'پخش نمونه', settings: {} },
    } as unknown as WorkspaceSnapshot;
    show(<InvoicesListView mode="sales" workspace={workspace} searchQuery="" onSelectInvoice={vi.fn()} onConfirmDraft={vi.fn()} onCreateInvoice={vi.fn()} onSendAgain={vi.fn()} onInspectTrace={vi.fn()} />);
    const sheet = screen.getByRole('region', { name: 'برگهٔ فاکتور' });
    expect(within(talkButton(sheet)).getByRole('img', { name: NEW_TWO })).toBeTruthy();
    fireEvent.click(talkButton(sheet));
    expect(await screen.findByRole('dialog', { name: 'گفت‌وگو دربارهٔ فاکتور فروش F-1' })).toBeTruthy();
    await waitFor(() => expect(asked).toEqual(['/api/conversations/record/invoice/inv_1']));
  });

  it('opens in place in the panel of all its details, which is what a phone shows', async () => {
    screenIs(false);
    show(
      <DetailPanel
        item={{ kind: 'invoice', invoice }}
        parties={[]}
        checks={[]}
        onClose={vi.fn()}
        onChangeCheckStatus={vi.fn(async () => {})}
        onSendReminder={vi.fn(async () => {})}
        onConfirmDraft={vi.fn(async () => {})}
        onReverseInvoice={vi.fn(async () => {})}
      />
    );
    const panel = screen.getByLabelText('جزئیات انتخاب‌شده');
    expect(talkButton(panel).getAttribute('aria-expanded')).toBe('false');
    expect(within(talkButton(panel)).getByRole('img', { name: NEW_TWO })).toBeTruthy();
    fireEvent.click(talkButton(panel));
    expect((await within(panel).findByRole('alert')).textContent).toBe('این گفت‌وگو برای شما باز نیست.');
    expect(asked).toEqual(['/api/conversations/record/invoice/inv_1']);
  });
});

describe('the conversation of a task', () => {
  const panelOf = (item: WorkCenterInboxItem) => (
    <WorkCenterDetailPanel
      item={item}
      users={[]}
      busy={false}
      errorMsg={null}
      onClose={vi.fn()}
      onTransitionTask={vi.fn()}
      onDecideApproval={vi.fn()}
      onHandoffAction={vi.fn()}
      onRetryMission={vi.fn()}
      onDecideMission={vi.fn()}
      onMarkNotificationRead={vi.fn()}
    />
  );

  it('opens in place in the panel of the task', async () => {
    screenIs(true);
    show(panelOf(task));
    const button = screen.getByRole('button', { name: /^گفت‌وگو/ });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(within(button).getByRole('img', { name: NEW_TWO })).toBeTruthy();
    fireEvent.click(button);
    expect((await screen.findByRole('alert')).textContent).toBe('این گفت‌وگو برای شما باز نیست.');
    expect(asked).toEqual(['/api/conversations/record/task/t1']);
  });

  it('closes when the panel goes on to another task', async () => {
    screenIs(true);
    const view = show(panelOf(task));
    fireEvent.click(screen.getByRole('button', { name: /^گفت‌وگو/ }));
    await screen.findByRole('alert');
    const other = { ...task, id: 'task:t2', sourceRecordId: 't2', task: { ...task.task!, id: 't2' } } as WorkCenterInboxItem;
    view.rerender(<TalkContext.Provider value={{ token: 'tok', myUserId: 'u_me', talk: 't0', list: EVERY }}>{panelOf(other)}</TalkContext.Provider>);
    const button = screen.getByRole('button', { name: /^گفت‌وگو/ });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(within(button).queryByRole('img')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not offered on what is not a task', () => {
    screenIs(true);
    show(panelOf({ ...task, kind: 'notification', task: undefined } as unknown as WorkCenterInboxItem));
    expect(screen.queryByRole('button', { name: /^گفت‌وگو/ })).toBeNull();
  });
});
