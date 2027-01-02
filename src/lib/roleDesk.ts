/**
 * Each person's own desk: the buttons of their job, the name of the figures they watch, the questions they would
 * ask, and what is waiting for them and nobody else. Nothing here decides what a person may do: a button is left
 * out when the permission the server checks is missing, and the server still decides.
 */
import { awaitsApproval, wasSentBack } from '../engine/approvals.ts';
import type { BiMeasure } from '../engine/biQuery.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { RoleId } from '../engine/osContracts.ts';
import type { HeldStockCount, InvoiceRecord } from '../engine/types.ts';
import type { PermissionKey } from '../navigation/navigationRegistry.ts';

export type DeskActionId =
  | 'sale' | 'sale_return' | 'purchase' | 'purchase_return' | 'settlement' | 'expense' | 'check' | 'party' | 'product' | 'scan' | 'stock';

export interface DeskAction {
  id: DeskActionId;
  labelFa: string;
  labelEn: string;
}

export interface RoleDesk {
  /** The first is the work of the job; the rest stand beside it, quieter. */
  actions: DeskAction[];
  figuresFa: string;
  figuresEn: string;
  /** Whether how sales went is this desk's business. */
  salesTrend: boolean;
  /** What this job would ask of the figures, first to last. */
  ask: BiMeasure[];
}

const MOST = 4;
type Offer = [id: DeskActionId, needs: PermissionKey, labelFa: string, labelEn: string];

const SALE: Offer = ['sale', 'create_sale', 'فاکتور فروش جدید', 'New sale'];
const PURCHASE: Offer = ['purchase', 'create_purchase', 'فاکتور خرید جدید', 'New purchase'];
const PAY: Offer = ['settlement', 'create_settlement', 'دریافت و پرداخت', 'Receive or pay'];
const EXPENSE: Offer = ['expense', 'create_expense', 'ثبت هزینه', 'Expense'];

const DESKS: Partial<Record<RoleId, { offers: Offer[] } & Omit<RoleDesk, 'actions'>>> = {
  sales: {
    offers: [
      SALE,
      ['settlement', 'create_settlement', 'دریافت از مشتری', 'Receive from a customer'],
      ['party', 'create_party', 'مشتری جدید', 'New customer'],
      ['sale_return', 'create_sale', 'برگشت از فروش', 'Sale return'],
    ],
    figuresFa: 'فروش من', figuresEn: 'My sales', salesTrend: true,
    ask: ['sales', 'cheques_in', 'sale_returns', 'average_invoice', 'low_stock'],
  },
  buyer: {
    offers: [
      PURCHASE,
      ['scan', 'create_purchase', 'اسکن فاکتور خرید', 'Scan a purchase invoice'],
      ['party', 'create_party', 'تأمین‌کنندهٔ جدید', 'New supplier'],
      ['purchase_return', 'create_purchase', 'برگشت به تأمین‌کننده', 'Return to a supplier'],
    ],
    figuresFa: 'خرید و تأمین', figuresEn: 'Buying', salesTrend: false,
    ask: ['purchases', 'low_stock', 'payables', 'stock_value', 'stale_stock'],
  },
  warehouse: {
    offers: [
      ['stock', 'view_inventory', 'موجودی و انبار', 'Stock'],
      ['scan', 'view_inventory', 'اسکن فاکتور خرید', 'Scan a purchase invoice'],
      ['product', 'create_product', 'کالای جدید', 'New item'],
    ],
    figuresFa: 'انبار امروز', figuresEn: 'The warehouse today', salesTrend: false,
    ask: ['low_stock', 'stock_value', 'stale_stock', 'purchases'],
  },
  accountant: {
    offers: [PAY, EXPENSE, ['check', 'create_check', 'ثبت چک', 'Cheque'], SALE],
    figuresFa: 'پول و مطالبات', figuresEn: 'Money and receivables', salesTrend: true,
    ask: ['receivables', 'payables', 'cheques_due', 'expenses', 'operating_profit'],
  },
  admin: {
    offers: [SALE, PURCHASE, PAY, EXPENSE],
    figuresFa: 'پول و مطالبات', figuresEn: 'Money and receivables', salesTrend: true,
    ask: ['sales', 'receivables', 'gross_profit', 'low_stock', 'expenses'],
  },
};

/** A job with no desk of its own is offered whatever it may do, in the order most businesses do it. */
const ANYONE = {
  offers: [SALE, PURCHASE, PAY, EXPENSE, ['party', 'create_party', 'مشتری یا تأمین‌کننده', 'New party'] as Offer, ['product', 'create_product', 'کالای جدید', 'New item'] as Offer],
  figuresFa: 'کار من', figuresEn: 'My work', salesTrend: false,
  ask: ['sales', 'purchases', 'low_stock'] as BiMeasure[],
};

export function roleDesk(roleId: RoleId, may: (permission: PermissionKey) => boolean): RoleDesk {
  const { offers, ...rest } = DESKS[roleId] ?? ANYONE;
  return {
    ...rest,
    actions: offers
      .filter(([, needs]) => may(needs))
      .slice(0, MOST)
      .map(([id, , labelFa, labelEn]) => ({ id, labelFa, labelEn })),
  };
}

export interface WaitingRow {
  id: 'approve' | 'returned' | 'counts' | 'count_back' | 'prices' | 'half' | 'sent' | 'count_sent';
  textFa: string;
  textEn: string;
  /** `act`: theirs to do now. `warn`: came back to them. `quiet`: nothing to do but know. */
  tone: 'act' | 'warn' | 'quiet';
  open: 'approvals' | 'sales' | 'purchases' | 'resume' | 'prices' | 'counts';
}

const isPurchase = (inv: Pick<InvoiceRecord, 'type'>) => inv.type === 'purchase' || inv.type === 'purchase_return';

/**
 * What waits for this person: invoices they can approve, their own that came back, sale prices to look at after a
 * dearer purchase, the half-written ones on this device, and those they sent to somebody else. A draft of somebody else that they cannot approve is not theirs.
 */
export function waitingForMe(input: {
  invoices: ReadonlyArray<InvoiceRecord>;
  userId: string | undefined;
  /** Whether this person may post this very draft: the server's own answer where there is one. */
  mayConfirm: (draft: InvoiceRecord) => boolean;
  halfWritten: number;
  /** Goods bought dearer whose sale price is still to be looked at; only whoever sets prices is sent any. */
  priceReviews?: number;
  /** Stock counts kept for an approval: the server sends a person their own and those they may decide. */
  stockCounts?: ReadonlyArray<Pick<HeldStockCount, 'status' | 'mine' | 'mayDecide'>>;
}): WaitingRow[] {
  const { invoices, userId, mayConfirm, halfWritten, priceReviews = 0, stockCounts = [] } = input;
  const countsToDecide = stockCounts.filter((c) => c.status === 'waiting' && c.mayDecide).length;
  const countsBack = stockCounts.filter((c) => c.status === 'sent_back' && c.mine).length;
  const countsSent = stockCounts.filter((c) => c.status === 'waiting' && c.mine && !c.mayDecide).length;
  const n = (value: number) => toPersianDigits(value);
  const toApprove: InvoiceRecord[] = [];
  const cameBack: InvoiceRecord[] = [];
  const sent: InvoiceRecord[] = [];
  for (const inv of invoices) {
    const mine = userId !== undefined && inv.createdBy === userId;
    if (awaitsApproval(inv)) {
      if (mayConfirm(inv)) toApprove.push(inv);
      else if (mine) sent.push(inv);
    } else if (mine && wasSentBack(inv)) cameBack.push(inv);
  }
  const place = (list: InvoiceRecord[]) => (list.some((inv) => !isPurchase(inv)) ? 'sales' : 'purchases');
  const rows: WaitingRow[] = [];
  if (toApprove.length > 0) {
    const under = toApprove.filter((inv) => inv.priceChange).length;
    rows.push({
      id: 'approve',
      textFa: `${n(toApprove.length)} فاکتور منتظر تأیید شما${under > 0 ? `، ${n(under)} فاکتور زیر قیمت فهرست` : ''}`,
      textEn: `${toApprove.length} invoice(s) waiting for your approval${under > 0 ? `, ${under} under the price list` : ''}`,
      tone: 'act',
      open: 'approvals',
    });
  }
  if (cameBack.length > 0) {
    rows.push({
      id: 'returned',
      textFa: `${n(cameBack.length)} فاکتور شما برگشت خورده است`,
      textEn: `${cameBack.length} of your invoices came back`,
      tone: 'warn',
      open: place(cameBack),
    });
  }
  if (countsToDecide > 0) {
    rows.push({
      id: 'counts',
      textFa: `${n(countsToDecide)} شمارش انبار منتظر تأیید شما`,
      textEn: `${countsToDecide} stock count(s) waiting for your approval`,
      tone: 'act',
      open: 'counts',
    });
  }
  if (countsBack > 0) {
    rows.push({
      id: 'count_back',
      textFa: countsBack > 1 ? `${n(countsBack)} شمارش انبار شما برگشته است` : 'شمارش انبار شما برگشته است',
      textEn: `${countsBack} of your stock counts came back`,
      tone: 'warn',
      open: 'counts',
    });
  }
  if (priceReviews > 0) {
    rows.push({
      id: 'prices',
      textFa: `قیمت فروش ${n(priceReviews)} کالا پس از خرید گران‌تر بازبینی نشده است`,
      textEn: `${priceReviews} sale price(s) to look at after a dearer purchase`,
      tone: 'act',
      open: 'prices',
    });
  }
  if (halfWritten > 0) {
    rows.push({
      id: 'half',
      textFa: `${n(halfWritten)} فاکتور نیمه‌کاره روی این دستگاه دارید`,
      textEn: `${halfWritten} half-written invoice(s) on this device`,
      tone: 'act',
      open: 'resume',
    });
  }
  if (sent.length > 0) {
    rows.push({
      id: 'sent',
      textFa: `${n(sent.length)} فاکتور فرستاده‌اید که منتظر تأیید است`,
      textEn: `${sent.length} invoice(s) you sent are waiting for approval`,
      tone: 'quiet',
      open: place(sent),
    });
  }
  if (countsSent > 0) {
    rows.push({
      id: 'count_sent',
      textFa: countsSent > 1 ? `${n(countsSent)} شمارش انبار شما منتظر تأیید مالک است` : 'شمارش انبار شما منتظر تأیید مالک است',
      textEn: `${countsSent} of your stock counts wait for the owner`,
      tone: 'quiet',
      open: 'counts',
    });
  }
  return rows;
}
