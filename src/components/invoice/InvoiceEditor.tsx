import { useContext, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Eye, EyeOff, History, Minus, Plus, Search, ShoppingBasket, Trash2, UserRound, X } from 'lucide-react';
import { computeInvoiceTotals, validateSayadId } from '../../engine/accounting.ts';
import { invoiceConfirmPermissions } from '../../engine/authorization.ts';
import { defaultWarehouse, findGoods, goodsIndex, invoiceProfit, priceFor, rowProfit, stockPlaces, usualBasket, type GoodsGroups, type PriceSource, type RowProfit, type StockPlaces } from '../../engine/invoiceDraft.ts';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../../engine/jalali.ts';
import { applyBasisPoints, formatToman } from '../../engine/money.ts';
import { formatBpsFa, normalizePersianText, toAsciiDigits, toPersianDigits } from '../../engine/persian.ts';
import { creditStanding } from '../../engine/saleCredit.ts';
import type { InvoiceLineInput, InvoiceRecord, InvoiceType, Party, PartyBalanceSummary, Product, StockClaimRow, WarehouseStockRow } from '../../engine/types.ts';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import { ConflictHttpError } from '../../lib/apiClient.ts';
import { ageWords, copyStore, reviveCopy, type WorkingCopy } from '../../lib/invoiceCopies.ts';
import { cleanPriceReason, priceChangeOf, priceChangeWords, type PriceChange } from '../../engine/priceRule.ts';
import { Sheet, SHEET_WORDS } from './InvoiceSheet.tsx';
import { guessCategory, namesLike, usedUnits } from '../../lib/productDraft.ts';
import { isAnswerLost } from '../../lib/retryKeys.ts';
import { DateInput } from '../forms/DateInput.tsx';
import { MoneyInput } from '../forms/MoneyInput.tsx';
import { QuantityInput } from '../forms/QuantityInput.tsx';
import { QuestionDialog } from '../os/QuestionDialog.tsx';
import { SaleCreditContext } from '../os/SaleCreditLine.tsx';
import { hasKeyboard, useFormDialog } from '../os/useFormDialog.tsx';

type PaymentMode = 'credit' | 'cash' | 'bank' | 'check';

interface Line {
  key: string;
  product: Product;
  qty: number | null;
  unitPriceRial: number | null;
  /** `typed`: somebody changed the price by hand, so choosing another customer leaves it alone. `purchase`: the server put it from the purchase being returned. */
  source: PriceSource | 'typed' | 'purchase';
  /** For goods kept by lot, on a document that brings them in. */
  lotNumber?: string;
  expiryDateIso?: string;
}

const SOURCE_FA: Record<Line['source'], string> = {
  card: 'قیمت کارت کالا',
  wholesale: 'قیمت عمده',
  institutional: 'قیمت سازمانی',
  vip: 'قیمت ویژه',
  last_cost: 'آخرین بهای خرید',
  typed: 'دستی',
  purchase: 'از فاکتور خرید',
  none: 'قیمت ندارد',
};
/** What changes with the kind of document. Everything else on the screen is the same for the four of them. */
const KIND: Record<
  InvoiceType,
  { title: string; who: string; newWho: string; side: 'customer' | 'supplier'; /** The goods leave the warehouse. */ out: boolean; isReturn: boolean; list: string; warehouse: string; sheetWho: string; total: string; bought: string }
> = {
  sale: { title: SHEET_WORDS.sale.title, who: 'مشتری', newWho: 'مشتری تازه', side: 'customer', out: true, isReturn: false, list: 'فاکتورهای فروش', warehouse: 'از انبار', sheetWho: SHEET_WORDS.sale.who, total: SHEET_WORDS.sale.total, bought: '' },
  purchase: { title: SHEET_WORDS.purchase.title, who: 'تأمین‌کننده', newWho: 'تأمین‌کنندهٔ تازه', side: 'supplier', out: false, isReturn: false, list: 'فاکتورهای خرید', warehouse: 'به انبار', sheetWho: SHEET_WORDS.purchase.who, total: SHEET_WORDS.purchase.total, bought: '' },
  sale_return: { title: SHEET_WORDS.sale_return.title, who: 'مشتری', newWho: 'مشتری تازه', side: 'customer', out: false, isReturn: true, list: 'برگشت‌های فروش', warehouse: 'به انبار', sheetWho: SHEET_WORDS.sale_return.who, total: SHEET_WORDS.sale_return.total, bought: 'فروخته' },
  purchase_return: { title: SHEET_WORDS.purchase_return.title, who: 'تأمین‌کننده', newWho: 'تأمین‌کنندهٔ تازه', side: 'supplier', out: true, isReturn: true, list: 'برگشت‌های خرید', warehouse: 'از انبار', sheetWho: SHEET_WORDS.purchase_return.who, total: SHEET_WORDS.purchase_return.total, bought: 'خریده' },
};
/** What the server may ask before it posts; each answer is sent with the same invoice again. */
type Answer = { zeroPriceConfirmed?: true; separateFromReceipts?: true; separateFromReturns?: true; originalInvoiceId?: string; withoutOriginalInvoice?: true };
const PAYMENT_FA: Record<PaymentMode, string> = { credit: 'نسیه', cash: 'نقد', bank: 'کارت یا حواله', check: 'چک' };
const LEVEL_COLOR: Record<StockPlaces['level'], string> = { ok: 'var(--status-success)', low: 'var(--status-warning)', out: 'var(--status-danger)' };
const num = (n: number) => toPersianDigits(n.toLocaleString('en-US'));
const money = (rial: number) => formatToman(rial, { withUnit: false });
const BARE = 'w-full bg-transparent border-0 outline-none text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-tertiary)]';

const HIDE_COST_KEY = 'beris.invoice_hide_cost';
/** «خرید ۷۰٬۰۰۰، سود ۲۶٪», or the warning that replaces it on a row priced under its cost. */
const costWords = (earned: RowProfit) =>
  earned.belowCost ? `زیر قیمت خرید (${money(earned.costRial)})` : [`خرید ${money(earned.costRial)}`, earned.marginPct === null ? '' : `سود ${num(earned.marginPct)}٪`].filter(Boolean).join('، ');

let lineCount = 0;
const NO_CHEQUE = { sayadId: '', serialNumber: '', bankName: '' };
/** The name a half-written invoice is kept under on this device, and the name its posting carries to the server. */
const newCopy = () => ({ id: `wc_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, createdAt: new Date().toISOString() });

/** True on a screen wide enough for the sheet to stand beside the rows. Each part of the form is on the page once. */
function useWide(): boolean {
  const query = '(min-width: 1024px)';
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches === true);
  useEffect(() => {
    const media = window.matchMedia?.(query);
    if (!media) return;
    const onChange = () => setWide(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  return wide;
}

/**
 * The screen an invoice is written on: rows to work in on one side; the customer, the sheet as it will be printed and
 * the payment on the other. On a narrow screen the same parts follow each other and the sheet opens from the footer.
 */
export function InvoiceEditor({
  type = 'sale',
  parties,
  products,
  warehouseStock,
  stockClaims,
  invoices,
  partyBalances,
  businessName,
  initialPartyId,
  onClose,
  onSubmitInvoice,
  onCreateParty,
  onCreateProduct,
}: {
  type?: InvoiceType;
  parties: Party[];
  products: Product[];
  warehouseStock?: WarehouseStockRow[];
  stockClaims?: StockClaimRow[];
  invoices: InvoiceRecord[];
  partyBalances?: PartyBalanceSummary[];
  businessName: string;
  initialPartyId?: string;
  /** `kept`: rows were left unposted and are kept on this device, so the person can be told where to find them. */
  onClose: (kept?: boolean) => void;
  /** Answers `false` when nothing was saved and the form should stay open. `requestSeed` names this invoice to the server. */
  onSubmitInvoice: (payload: Record<string, unknown>, info?: { grandTotalRial: number; requestSeed?: string }) => Promise<void | false>;
  /** Adds a customer or a supplier and answers with their id; nothing when they could not be added now (waiting to be sent). */
  onCreateParty?: (party: { name: string; phone: string; type: 'customer' | 'supplier' }) => Promise<string | null | undefined>;
  /** Adds goods to the catalogue and answers their id; nothing when the request waits to be sent. Throws with the reason when refused. */
  onCreateProduct?: (goods: NewGoodsDraft) => Promise<string | null | undefined>;
}) {
  const kind = KIND[type];
  const today = todayIsoDate();
  const { warehouses, authContext } = useWorkspaceContext();
  const credit = useContext(SaleCreditContext);
  const reducedMotion = useReducedMotion();
  const wide = useWide();
  const panelRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const titleId = useId();

  const [partyId, setPartyId] = useState(initialPartyId ?? '');
  const [lines, setLines] = useState<Line[]>([]);
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('credit');
  const [typedDueDays, setDueDays] = useState<number | null>();
  const [typedDiscountRial, setDiscountRial] = useState<number | null>();
  const [warehouseId, setWarehouseId] = useState('');
  const [cheque, setCheque] = useState(NO_CHEQUE);
  const [error, setError] = useState<string | null>(null);
  /** The question the last press ended in; its answer is a button beside the message. */
  const [asked, setAsked] = useState<'free' | 'receipts' | 'returns' | null>(null);
  const [priceReason, setPriceReason] = useState('');
  /** What the server found under its own list, when that is not the list on this screen. */
  const [serverPriceChange, setServerPriceChange] = useState<Pick<PriceChange, 'lines' | 'extraDiscountRial'> | null>(null);
  const reasonRef = useRef<HTMLInputElement>(null);
  /** The goods a person said are free; another free row asks again. */
  const [confirmedFree, setConfirmedFree] = useState('');
  // «It is another return» has to survive the next question (which sale it was), or the two would ask in turns for ever.
  const [returnsSeparate, setReturnsSeparate] = useState(false);
  /** The invoices a return may belong to, when the server asks. An empty list: none is recorded. Null: it did not ask. */
  const [candidates, setCandidates] = useState<Array<{ id: string; number: string; issueDateIso: string }> | null>(null);
  /** The purchase whose prices stand in a purchase return. */
  const [origin, setOrigin] = useState<{ id: string; number: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);


  // ── what is written is kept on this device from its first row until it is posted or thrown away ──
  const businessId = authContext?.businessId;
  const userId = authContext?.userId;
  const store = useMemo(() => copyStore({ businessId, userId }), [businessId, userId]);
  const [copy, setCopy] = useState(newCopy);
  const [copies, setCopies] = useState<WorkingCopy[]>(() => store?.list() ?? []);
  const [stored, setStored] = useState(true);
  const [unansweredAt, setUnansweredAt] = useState<string>();
  const [copiesOpen, setCopiesOpen] = useState(false);
  const [discarding, setDiscarding] = useState<'this' | WorkingCopy | null>(null);
  const postedRef = useRef(false);
  useEffect(() => {
    if (!store || postedRef.current) return;
    if (!lines.length) {
      store.drop(copy.id);
      setStored(true);
      return;
    }
    setStored(
      store.put({
        ...copy,
        type,
        partyId,
        warehouseId,
        lines: lines.map((l) => ({
          productId: l.product.id,
          qty: l.qty,
          unitPriceRial: l.unitPriceRial,
          typed: l.source === 'typed',
          ...(l.lotNumber ? { lotNumber: l.lotNumber } : {}),
          ...(l.expiryDateIso ? { expiryDateIso: l.expiryDateIso } : {}),
        })),
        paymentMode,
        ...(typedDueDays !== undefined ? { dueDays: typedDueDays } : {}),
        ...(typedDiscountRial !== undefined ? { discountRial: typedDiscountRial } : {}),
        ...(cheque.sayadId || cheque.serialNumber || cheque.bankName ? { cheque } : {}),
        ...(priceReason.trim() ? { priceReason } : {}),
        updatedAt: new Date().toISOString(),
        ...(unansweredAt ? { unansweredAt } : {}),
      })
    );
  }, [store, copy, type, partyId, warehouseId, lines, paymentMode, typedDueDays, typedDiscountRial, cheque, unansweredAt, priceReason]);
  /** Nothing would be lost by closing: there are no rows, or this device holds them. */
  const safe = lines.length === 0 || (store !== null && stored);
  // A half-written purchase is taken up from the purchase screen, a sale from the sale screen.
  const others = copies.filter((c) => c.id !== copy.id && c.type === type);
  const nameOf = (c: WorkingCopy) => parties.find((p) => p.id === c.partyId)?.name ?? `بدون ${kind.who}`;

  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({ open: true, panelRef, onClose: () => onClose(lines.length > 0 && safe), busy, kept: safe });

  const party = parties.find((p) => p.id === partyId);
  const fromWarehouseId = warehouses.length > 1 ? warehouseId || defaultWarehouse(warehouses)!.id : '';
  const placesOf = (product: Product) => stockPlaces(product, fromWarehouseId, warehouses, warehouseStock, stockClaims);
  const canPost = !authContext || invoiceConfirmPermissions(type).some((p) => authContext.permissions.includes(p));
  // What the goods cost is shown only to somebody the business lets see it, and never when the app cannot tell.
  const mayCost = authContext?.scopes.costPriceAllowed === true;
  const [costHidden, setCostHidden] = useState(() => {
    try {
      return localStorage.getItem(HIDE_COST_KEY) === '1';
    } catch {
      return false;
    }
  });
  // What a row earns is a matter of a sale; a purchase says instead how its price stands against the last one.
  const showCost = mayCost && !costHidden && type === 'sale';
  // The server decides who may add a customer or a supplier; the offer is made only to somebody it will not refuse.
  const roles = authContext ? [authContext.effectiveRoleId, ...(authContext.activeRoles ?? [])] : [];
  const mayAddParty =
    !!authContext &&
    authContext.active === true &&
    (authContext.isOwnerOrAdmin === true ||
      roles.some((role) => role === 'admin' || role === 'accountant') ||
      (kind.side === 'customer' ? authContext.permissions.includes('sales.customer.manage') : roles.includes('buyer')));
  // Goods nobody has are met while buying them. The same people the server lets add goods anywhere else.
  const mayAddGoods =
    type === 'purchase' &&
    !!authContext &&
    authContext.active === true &&
    (authContext.isOwnerOrAdmin === true || roles.some((role) => role === 'admin' || role === 'accountant' || role === 'warehouse' || role === 'buyer'));
  const needsLot = (l: Line) => (type === 'purchase' || type === 'sale_return') && l.product.trackBatches === true;
  const toggleCost = () => {
    setCostHidden((was) => {
      try {
        if (was) localStorage.removeItem(HIDE_COST_KEY);
        else localStorage.setItem(HIDE_COST_KEY, '1');
      } catch {
        // a browser that keeps nothing: the choice lasts for this form only
      }
      return !was;
    });
  };

  // The terms in the file of the party are theirs for a sale or a purchase; a return has none of its own.
  const termsFromFile = type === 'sale' || type === 'purchase' ? party?.paymentTermsDays : undefined;
  const dueDays = typedDueDays === undefined ? termsFromFile ?? 30 : typedDueDays;
  const subtotalRial = lines.reduce((sum, l) => sum + (l.qty ?? 0) * (l.unitPriceRial ?? 0), 0);
  const contractBps = type === 'sale' ? party?.contractDiscountBps ?? 0 : 0;
  const contractDiscountRial = Number.isSafeInteger(subtotalRial) ? applyBasisPoints(subtotalRial, contractBps) : 0;
  const discountRial = typedDiscountRial === undefined ? contractDiscountRial || null : typedDiscountRial;
  const complete = lines.length > 0 && lines.every((l) => l.qty !== null && l.unitPriceRial !== null);

  const totals = useMemo(() => {
    if (!complete) return null;
    try {
      const net = Math.max(0, subtotalRial - Math.min(subtotalRial, discountRial ?? 0));
      return computeInvoiceTotals({
        type,
        partyId,
        issueDateIso: today,
        dueDateIso: addDaysIso(today, dueDays ?? 0),
        lines: lines.map((l) => ({ productId: l.product.id, description: l.product.name, qty: l.qty ?? 0, unit: l.product.unit, unitPriceRial: l.unitPriceRial ?? 0 })),
        invoiceDiscountRial: Math.min(subtotalRial, discountRial ?? 0),
        paidCashRial: paymentMode === 'cash' ? net : 0,
        paidBankRial: paymentMode === 'bank' ? net : 0,
        paidCheckRial: paymentMode === 'check' ? net : 0,
      });
    } catch {
      return null;
    }
  }, [complete, lines, subtotalRial, discountRial, partyId, today, dueDays, paymentMode, type]);
  const payableRial = totals?.grandTotalRial ?? Math.max(0, subtotalRial - (discountRial ?? 0));
  // The price most rows carry; only a row that differs says where its price came from.
  const usualSource: Line['source'] =
    type === 'purchase' ? 'last_cost' : type === 'purchase_return' ? 'none' : party?.pricingTier && party.pricingTier !== 'standard' ? party.pricingTier : 'card';
  const sourceWords = (source: Line['source']) => (source === usualSource ? null : type === 'purchase' && source === 'none' ? 'خرید قبلی ندارد' : SOURCE_FA[source]);
  // ── a sale under the price list ──
  const saleNote = (l: Line): { text: string } | null => {
    if (type !== 'sale' || l.unitPriceRial === null) return null;
    const list = priceFor(l.product, party, type).rial;
    if (!list || l.unitPriceRial >= list) return null;
    const less = Math.round(((list - l.unitPriceRial) * 100) / list);
    // It begins with a word: the separating dot before it reads as a zero beside a number.
    return { text: less > 0 ? `از قیمت فهرست ${num(less)}٪ کمتر (${money(list)})` : `کمتر از قیمت فهرست (${money(list)})` };
  };
  const priceChange = useMemo(
    () =>
      type !== 'sale'
        ? null
        : priceChangeOf(
            lines.flatMap((l) =>
              l.qty === null || l.unitPriceRial === null
                ? []
                : [{ description: l.product.name, qty: l.qty, unitPriceRial: l.unitPriceRial, listUnitPriceRial: priceFor(l.product, party, type).rial }]
            ),
            discountRial ?? 0,
            contractBps
          ),
    [type, lines, party, discountRial, contractBps]
  );
  // Everyone but the owner says why. The server decides; this only tells the person before they press, not after.
  const shownPriceChange = serverPriceChange ?? priceChange;
  const asksReason = type === 'sale' && (serverPriceChange !== null || (priceChange !== null && authContext?.isOwnerOrAdmin === false));
  useEffect(() => {
    if (serverPriceChange) reasonRef.current?.focus();
  }, [serverPriceChange]);
  // What the customer owes is said as soon as they are chosen; what this invoice adds joins it once there are rows.
  const owes = type === 'sale' && party && credit?.owedBy ? creditStanding(party, credit.owedBy(party.id), totals?.remainingCreditRial ?? 0) : null;
  const balance = partyBalances?.find((b) => b.partyId === partyId);
  const overdueDays = type === 'sale' ? balance?.maxOverdueDays ?? 0 : 0;
  // For the other documents, where the account with this party stands today, in one chip.
  const standing = type === 'sale' || !balance?.netReceivableRial ? null : balance.netReceivableRial;
  const standingWords =
    standing === null
      ? null
      : kind.side === 'supplier'
        ? standing < 0 ? `بدهی ما ${money(-standing)} تومان` : `طلب ما ${money(standing)} تومان`
        : standing > 0 ? `بدهی ${money(standing)} تومان` : `بستانکار ${money(-standing)} تومان`;
  /** How the price typed in a purchase stands against what the goods cost before and what they are sold at. */
  const purchaseNote = (l: Line): { text: string; danger?: boolean } | null => {
    if (type !== 'purchase' || l.unitPriceRial === null || l.product.kind === 'service') return null;
    const { unitPriceRial: soldAt, costPriceRial: costBefore } = l.product;
    if (soldAt > 0 && l.unitPriceRial > soldAt) return { text: `بالاتر از قیمت فروش (${money(soldAt)})`, danger: true };
    if (costBefore > 0 && l.unitPriceRial > costBefore) return { text: `گران‌تر از میانگین خرید (${money(costBefore)})` };
    return null;
  };
  const basket = useMemo(() => (partyId ? usualBasket(invoices, partyId, type) : []), [invoices, partyId, type]);
  const basketLeft = basket.filter((item) => products.some((p) => p.id === item.productId) && !lines.some((l) => l.product.id === item.productId));

  const [toType, setToType] = useState<string | null>(null);
  // After the row is on the page: its quantity is ready to be typed over.
  useEffect(() => {
    if (!toType) return;
    const field = panelRef.current?.querySelector<HTMLInputElement>(`[data-line="${toType}"] [data-qty] input`);
    field?.focus();
    field?.select();
    setToType(null);
  }, [toType]);
  const focusQty = setToType;
  const change = (key: string, patch: Partial<Line>) => setLines((was) => was.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  /** One more of what is already in the invoice; otherwise a new row at the price this customer gets. */
  const add = (product: Product, qty = 1, thenType = true) => {
    setError(null);
    const already = lines.find((l) => l.product.id === product.id);
    if (already) {
      change(already.key, { qty: (already.qty ?? 0) + qty });
      if (thenType) focusQty(already.key);
      return;
    }
    const price = priceFor(product, party, type);
    const key = `l${++lineCount}`;
    setLines((was) => [...was, { key, product, qty, unitPriceRial: price.rial, source: price.source }]);
    if (thenType) focusQty(key);
  };
  const chooseParty = (id: string) => {
    setPartyId(id);
    setError(null);
    setAsked(null);
    // The purchase a return was priced from was this supplier's; with another, its prices go and the server is asked again.
    setOrigin(null);
    setCandidates(null);
    const next = parties.find((p) => p.id === id);
    // Prices nobody typed follow the customer: a wholesale customer gets the wholesale price.
    setLines((was) => was.map((l) => (l.source === 'typed' ? l : { ...l, ...(({ rial, source }) => ({ unitPriceRial: rial, source }))(priceFor(l.product, next, type)) })));
    // The goods are what comes next. On a phone the keyboard stays down until the person asks for it.
    if (hasKeyboard()) searchRef.current?.focus();
  };
  /** Answers whether the customer or supplier exists now; `false` when the request is waiting to be sent. */
  const addParty = async (wanted: { name: string; phone: string }) => {
    const id = await onCreateParty!({ ...wanted, type: kind.side });
    if (id) chooseParty(id);
    return !!id;
  };

  // Goods that were just made are in the next list the server sends; they join the invoice when they are there.
  const [awaitedGoods, setAwaitedGoods] = useState<string | null>(null);
  useEffect(() => {
    const made = awaitedGoods ? products.find((p) => p.id === awaitedGoods) : undefined;
    if (!made) return;
    setAwaitedGoods(null);
    add(made, 1, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitedGoods, products]);
  /** Answers whether the goods exist now; `false` when the request is waiting to be sent. */
  const addGoods = async (wanted: NewGoodsDraft) => {
    const id = await onCreateProduct!(wanted);
    if (id) setAwaitedGoods(id);
    return !!id;
  };

  const forgetQuestions = () => {
    setAsked(null);
    setConfirmedFree('');
    setReturnsSeparate(false);
    setCandidates(null);
    setOrigin(null);
    setServerPriceChange(null);
  };
  /** Puts a kept invoice on the screen. The one that was there stays kept under its own name. */
  const resume = (kept: WorkingCopy) => {
    const revived = reviveCopy(kept, products, parties);
    setCopy({ id: kept.id, createdAt: kept.createdAt });
    setPartyId(revived.party?.id ?? '');
    setLines(revived.lines.map((l) => ({ key: `l${++lineCount}`, ...l })));
    setPaymentMode(kept.paymentMode);
    setDueDays(kept.dueDays);
    setDiscountRial(kept.discountRial);
    setWarehouseId(warehouses.some((w) => w.id === kept.warehouseId) ? kept.warehouseId : '');
    setCheque(kept.cheque ?? NO_CHEQUE);
    setUnansweredAt(kept.unansweredAt);
    setPriceReason(kept.priceReason ?? '');
    forgetQuestions();
    setError(revived.goneGoods > 0 ? `${num(revived.goneGoods)} کالای این فاکتور دیگر در فهرست کالاها نیست و برداشته شد.` : null);
    setCopiesOpen(false);
    setCopies(store?.list() ?? []);
  };
  const discard = (what: 'this' | WorkingCopy) => {
    store?.drop(what === 'this' ? copy.id : what.id);
    if (what === 'this') {
      setCopy(newCopy());
      setPartyId('');
      setLines([]);
      setPaymentMode('credit');
      setDueDays(undefined);
      setDiscountRial(undefined);
      setCheque(NO_CHEQUE);
      setUnansweredAt(undefined);
      setPriceReason('');
      forgetQuestions();
      setError(null);
    }
    setDiscarding(null);
    setCopies(store?.list() ?? []);
  };

  const submit = async (answer: Answer = {}) => {
    const keepReturnsSeparate = answer.separateFromReturns === true || (returnsSeparate && Object.keys(answer).length > 0);
    setReturnsSeparate(keepReturnsSeparate);
    setError(null);
    setAsked(null);
    if (!partyId) return setError(`${kind.who} را انتخاب کنید.`);
    if (!lines.length) return setError('دست‌کم یک کالا به فاکتور اضافه کنید.');
    // The price of a purchase return is on its purchase: left empty, the server answers with it.
    const priceFromPurchase = type === 'purchase_return' && !answer.withoutOriginalInvoice;
    const unfinished = lines.find((l) => l.qty === null || (l.unitPriceRial === null && !priceFromPurchase));
    if (unfinished) return setError(`${unfinished.qty === null ? 'تعداد' : 'فی'} «${unfinished.product.name}» را بنویسید.`);
    const timed = paymentMode === 'credit' || paymentMode === 'check';
    if (dueDays === null && timed) return setError('مهلت تسویه را به روز بنویسید.');
    if (!totals && !(priceFromPurchase && lines.some((l) => l.unitPriceRial === null))) return setError('جمع این فاکتور حساب نشد؛ تعداد، فی و تخفیف را بازبینی کنید.');
    const free = type === 'purchase_return' ? '' : lines.filter((l) => l.unitPriceRial === 0).map((l) => `«${l.product.name}»`).join('، ');
    const zeroPriceConfirmed = Boolean(free) && (answer.zeroPriceConfirmed === true || confirmedFree === free);
    setConfirmedFree(zeroPriceConfirmed ? free : '');
    if (free && !zeroPriceConfirmed) {
      setAsked('free');
      return setError(`فی ${free} صفر است. اگر رایگان نیست، مبلغ آن را بنویسید.`);
    }
    const sayad = validateSayadId(cheque.sayadId);
    if (paymentMode === 'check' && (!sayad.valid || !cheque.serialNumber.trim() || !cheque.bankName.trim()))
      return setError(sayad.message ?? 'شماره سریال و نام بانک چک را وارد کنید.');
    const withoutLot = lines.find((l) => needsLot(l) && (!l.lotNumber?.trim() || !l.expiryDateIso));
    if (withoutLot) return setError(`شماره لات و تاریخ انقضای «${withoutLot.product.name}» را وارد کنید.`);
    const reason = cleanPriceReason(priceReason);
    if (asksReason && !reason) {
      reasonRef.current?.focus();
      return setError('دلیل قیمت پایین‌تر از فهرست را بنویسید.');
    }
    setCandidates(null);
    setBusy(true);
    try {
      const total = totals?.grandTotalRial ?? 0;
      const saved = await onSubmitInvoice(
        {
          type,
          partyId,
          issueDateIso: today,
          dueDateIso: addDaysIso(today, timed ? dueDays ?? 0 : 0),
          lines: lines.map((l) => ({
            productId: l.product.id,
            description: l.product.name,
            qty: l.qty,
            unit: l.product.unit,
            unitPriceRial: l.unitPriceRial ?? 0,
            ...(needsLot(l) ? { lotNumber: l.lotNumber?.trim(), expiryDateIso: l.expiryDateIso } : {}),
          })),
          ...(fromWarehouseId ? { warehouseId: fromWarehouseId } : {}),
          invoiceDiscountRial: totals?.invoiceDiscountRial ?? discountRial ?? 0,
          paidCashRial: paymentMode === 'cash' ? total : 0,
          paidBankRial: paymentMode === 'bank' ? total : 0,
          paidCheckRial: paymentMode === 'check' ? total : 0,
          ...(paymentMode === 'check'
            ? { cheque: { sayadId: sayad.normalized, serialNumber: cheque.serialNumber.trim(), bankName: cheque.bankName.trim(), dueDateIso: addDaysIso(today, dueDays ?? 0) } }
            : {}),
          confirmNow: canPost,
          ...(reason && shownPriceChange ? { priceChangeReason: reason } : {}),
          ...(origin && !answer.withoutOriginalInvoice ? { originalInvoiceId: origin.id } : {}),
          ...answer,
          ...(zeroPriceConfirmed ? { zeroPriceConfirmed: true } : {}),
          ...(keepReturnsSeparate ? { separateFromReturns: true } : {}),
        },
        { grandTotalRial: total, requestSeed: copy.id }
      );
      if (saved !== false) {
        // It is an invoice now (or waits in the offline queue): nothing half-written is left behind.
        postedRef.current = true;
        store?.drop(copy.id);
        onClose(false);
      }
    } catch (err) {
      // No answer is not a no: the server may hold this invoice, and the person is told so until it is settled.
      if (isAnswerLost(err)) setUnansweredAt(new Date().toISOString());
      setError(err instanceof Error ? err.message : 'ثبت نشد؛ دوباره تلاش کنید.');
      // A question the server asks before it posts: the answer is a button, and nothing was recorded.
      const told = err instanceof ConflictHttpError ? err.payload ?? {} : {};
      setAsked(Array.isArray(told.uninvoicedReceipts) ? 'receipts' : Array.isArray(told.zeroPriceLines) ? 'free' : Array.isArray(told.uncreditedCustomerReturns) ? 'returns' : null);
      setCandidates(Array.isArray(told.originalInvoiceCandidates) ? (told.originalInvoiceCandidates as NonNullable<typeof candidates>) : null);
      const under = told.priceChange as Pick<PriceChange, 'lines' | 'extraDiscountRial'> | undefined;
      setServerPriceChange(under && Array.isArray(under.lines) && typeof under.extraDiscountRial === 'number' ? under : null);
      const priced = told.returnLines as InvoiceLineInput[] | undefined;
      if (Array.isArray(priced)) {
        // The prices of the purchase are put on the screen for the person to see; nothing is posted until they press again.
        setLines(
          priced.flatMap((l) => {
            const product = products.find((p) => p.id === l.productId);
            return product ? [{ key: `l${++lineCount}`, product, qty: l.qty, unitPriceRial: l.unitPriceRial, source: 'purchase' as const }] : [];
          })
        );
        setDiscountRial(priced.reduce((sum, l) => sum + (l.discountRial ?? 0), 0) || null);
        setOrigin((told.returnOrigin as { id: string; number: string } | undefined) ?? null);
        setError(null);
      }
    } finally {
      setBusy(false);
    }
  };

  // ── the pieces of the screen ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  const goods = (
    <GoodsSearch
      inputRef={searchRef}
      products={products}
      incoming={!kind.out}
      describe={(p) => ({ places: placesOf(p), price: priceFor(p, party, type).rial, costRial: showCost ? rowProfit(p, null, null)?.costRial ?? null : null })}
      onPick={(product, scanned) => add(product, 1, !scanned)}
      onCreate={onCreateProduct && mayAddGoods ? addGoods : undefined}
    />
  );
  const partyField = party ? (
    <div className="flex items-center gap-3 min-w-0">
      <span aria-hidden className="grid place-items-center size-10 shrink-0 rounded-full bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-bold">
        {party.name.trim().slice(0, 1)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="font-bold text-[15px] truncate">{party.name}</div>
        <div className="text-[12px] text-[var(--text-secondary)] truncate">
          {[party.phone && toPersianDigits(party.phone), kind.side === 'customer' && party.pricingTier && party.pricingTier !== 'standard' ? SOURCE_FA[party.pricingTier] : ''].filter(Boolean).join('، ') || kind.who}
        </div>
      </div>
      <button type="button" onClick={() => setPartyId('')} className="shrink-0 px-3 min-h-9 rounded-full text-[13px] text-[var(--brand-primary)] hover:bg-[var(--brand-primary-soft)] cursor-pointer">
        تغییر
      </button>
    </div>
  ) : (
    <PartySearch parties={parties} balances={partyBalances} side={kind.side} who={kind.who} newWho={kind.newWho} onPick={chooseParty} onCreate={onCreateParty && mayAddParty ? addParty : undefined} />
  );
  const used = owes && owes.limitRial > 0 && owes.owedNowRial !== null ? Math.max(0, owes.owedNowRial + owes.addsRial) / owes.limitRial : null;
  const partyFacts = party && (owes || overdueDays > 0 || basketLeft.length > 1 || standingWords) && (
    <div className="space-y-2.5 text-[12px]">
      {standingWords && (
        <div role="note" aria-label="حساب با این طرف">
          <Chip>{standingWords}</Chip>
        </div>
      )}
      {(owes || overdueDays > 0) && (
        <div role="note" aria-label="اعتبار مشتری" className="space-y-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {owes && owes.owedNowRial !== null && (
              <Chip>{owes.owedNowRial < 0 ? `بستانکار ${money(-owes.owedNowRial)} تومان` : owes.owedNowRial > 0 ? `بدهی ${money(owes.owedNowRial)} تومان` : 'بدهی ندارد'}</Chip>
            )}
            {owes && owes.overByRial > 0 && <Chip tone="danger">{`${money(owes.overByRial)} تومان بالاتر از سقف نسیه`}</Chip>}
            {overdueDays > 0 && <Chip tone="warning">{`${num(overdueDays)} روز معوق`}</Chip>}
          </div>
          {owes && used !== null && (
            <div className="space-y-1">
              <div className="h-1.5 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
                <div className="h-full rounded-full transition-[width]" style={{ width: `${Math.min(100, Math.round(used * 100))}%`, backgroundColor: used > 1 ? LEVEL_COLOR.out : used > 0.8 ? LEVEL_COLOR.low : 'var(--brand-primary)' }} />
              </div>
              <div className="text-[var(--text-secondary)] tabular-nums">{`سقف نسیه ${money(owes.limitRial)} تومان؛ ${lines.length ? 'با این فاکتور ' : ''}${num(Math.round(used * 100))}٪ آن پر ${lines.length ? 'می‌شود' : 'است'}`}</div>
            </div>
          )}
        </div>
      )}
      {basketLeft.length > 1 && (
        <button
          type="button"
          onClick={() => basketLeft.forEach((item) => add(products.find((p) => p.id === item.productId)!, item.qty, false))}
          className="inline-flex items-center gap-1 px-2.5 min-h-7 rounded-full bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-semibold cursor-pointer"
        >
          <ShoppingBasket aria-hidden className="size-3.5" />
          {`سبد همیشگی (${num(basketLeft.length)} کالا)`}
        </button>
      )}
    </div>
  );
  const rows = lines.map((line, i) => (
    <LineRow
      key={line.key}
      line={line}
      index={i + 1}
      places={placesOf(line.product)}
      incoming={!kind.out}
      earned={showCost ? rowProfit(line.product, line.qty, line.unitPriceRial) : null}
      note={type === 'sale' ? saleNote(line) : purchaseNote(line)}
      sourceWords={sourceWords(line.source)}
      pricePlaceholder={type === 'purchase_return' ? 'از فاکتور خرید' : 'فی'}
      lot={needsLot(line) ? { onLot: (lotNumber) => change(line.key, { lotNumber }), onExpiry: (expiryDateIso) => change(line.key, { expiryDateIso }) } : null}
      animate={!reducedMotion}
      onQty={(qty) => change(line.key, { qty })}
      onPrice={(unitPriceRial) => change(line.key, { unitPriceRial, source: 'typed' })}
      onRemove={() => setLines((was) => was.filter((l) => l.key !== line.key))}
      onDone={() => searchRef.current?.focus()}
    />
  ));
  // A return is settled on the account, in cash or by transfer; a cheque is written for a sale or a purchase.
  const modes = (Object.keys(PAYMENT_FA) as PaymentMode[]).filter((mode) => mode !== 'check' || !kind.isReturn);
  const payment = (
    <div className="space-y-2.5">
      <div role="radiogroup" aria-label="نحوه تسویه" className={`grid ${modes.length === 4 ? 'grid-cols-4' : 'grid-cols-3'} p-1 rounded-[14px] bg-[var(--bg-surface-muted)]`}>
        {modes.map((mode) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={paymentMode === mode}
            onClick={() => setPaymentMode(mode)}
            className={`min-h-9 rounded-[10px] text-[13px] cursor-pointer transition-colors ${
              paymentMode === mode ? 'bg-[var(--bg-surface-solid)] font-bold shadow-[var(--shadow-resting)]' : 'text-[var(--text-secondary)]'
            }`}
          >
            {PAYMENT_FA[mode]}
          </button>
        ))}
      </div>
      {(paymentMode === 'credit' || paymentMode === 'check') && (
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <span className="text-[var(--text-secondary)]">{paymentMode === 'check' ? 'سررسید چک' : 'مهلت تسویه'}</span>
          <span className="flex items-center gap-1.5">
            <span className="w-14 rounded-lg bg-[var(--bg-surface-muted)] px-2 py-1">
              <QuantityInput ariaLabel="مهلت تسویه (روز)" value={dueDays} onChange={setDueDays} min={0} className={`${BARE} text-center text-[13px]`} />
            </span>
            <span className="text-[var(--text-secondary)]">{`روز، تا ${jalaliDateLabel(addDaysIso(today, dueDays ?? 0))}`}</span>
          </span>
        </div>
      )}
      {paymentMode === 'check' && (
        <div className="grid grid-cols-3 gap-2">
          {(
            [
              ['sayadId', 'شناسه صیادی'],
              ['serialNumber', 'سریال چک'],
              ['bankName', 'بانک'],
            ] as const
          ).map(([field, label]) => (
            <input
              key={field}
              aria-label={label}
              placeholder={label}
              value={cheque[field]}
              onChange={(e) => setCheque({ ...cheque, [field]: e.target.value })}
              className="min-w-0 rounded-lg bg-[var(--bg-surface-muted)] px-2.5 py-2 text-[13px] outline-none focus:ring-2 focus:ring-[var(--brand-primary)]"
            />
          ))}
        </div>
      )}
    </div>
  );
  const earned = showCost ? invoiceProfit(lines, discountRial ?? 0) : null;
  const sums = (
    <dl className="space-y-1.5 text-[13px] tabular-nums">
      <div className="flex items-center justify-between">
        <dt className="text-[var(--text-secondary)]">{`جمع ${num(lines.length)} قلم`}</dt>
        <dd>{money(subtotalRial)}</dd>
      </div>
      <div className="flex items-center justify-between gap-3">
        <dt className="text-[var(--text-secondary)]">{typedDiscountRial === undefined && contractBps > 0 ? `تخفیف قرارداد (${formatBpsFa(contractBps)})` : 'تخفیف'}</dt>
        <dd className="w-32 rounded-lg bg-[var(--bg-surface-muted)] px-2 py-1">
          <MoneyInput ariaLabel="تخفیف کل فاکتور" valueRial={discountRial} onChange={setDiscountRial} placeholder="۰" className={`${BARE} text-end text-[13px]`} />
        </dd>
      </div>
      {mayCost && type === 'sale' && lines.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--text-secondary)]">
          <dt className="flex items-center gap-1">
            <button
              type="button"
              onClick={toggleCost}
              aria-label={costHidden ? 'نشان دادن قیمت خرید و سود' : 'پنهان کردن قیمت خرید و سود'}
              className="grid place-items-center size-7 -ms-1.5 rounded-full hover:bg-[var(--bg-surface-muted)] cursor-pointer"
            >
              {costHidden ? <EyeOff aria-hidden className="size-3.5" /> : <Eye aria-hidden className="size-3.5" />}
            </button>
            <span>{costHidden ? 'قیمت خرید پنهان است' : 'سود این فاکتور'}</span>
          </dt>
          {!costHidden && (
            <dd style={earned && earned.profitRial < 0 ? { color: LEVEL_COLOR.out } : undefined}>
              {earned ? `${money(earned.profitRial)}${earned.marginPct === null ? '' : ` (${num(earned.marginPct)}٪)`}` : 'نامشخص'}
            </dd>
          )}
        </div>
      )}
      {earned && earned.belowCost > 0 && <div className="text-[12px]" style={{ color: LEVEL_COLOR.out }}>{`${num(earned.belowCost)} ردیف زیر قیمت خرید است`}</div>}
    </dl>
  );
  const priceWords = asksReason && shownPriceChange ? priceChangeWords(shownPriceChange) : [];
  const priceAsk = asksReason && shownPriceChange && (
    <div role="group" aria-label="قیمت پایین‌تر از فهرست" className="space-y-2 rounded-xl bg-[var(--brand-primary-soft)] p-3 text-[12px] leading-5">
      <div className="text-[13px] font-semibold">قیمت پایین‌تر از فهرست</div>
      <ul className="space-y-0.5 text-[var(--text-secondary)] tabular-nums">
        {priceWords.slice(0, 3).map((words) => (
          <li key={words}>{words}</li>
        ))}
        {priceWords.length > 3 && <li>{`و ${num(priceWords.length - 3)} مورد دیگر`}</li>}
      </ul>
      <input
        ref={reasonRef}
        type="text"
        aria-label="دلیل قیمت پایین‌تر از فهرست"
        placeholder="دلیلش را بنویسید، مثلاً خرید عمده"
        value={priceReason}
        maxLength={200}
        onChange={(e) => setPriceReason(e.target.value)}
        className="min-h-11 w-full rounded-lg bg-[var(--bg-surface-solid)] px-2.5 text-[13px] outline-none focus:ring-2 focus:ring-[var(--brand-primary)] sm:min-h-9"
      />
      <p className="text-[var(--text-secondary)]">{canPost ? 'این دلیل کنار فاکتور می‌ماند.' : 'کسی که فاکتور را تأیید می‌کند این دلیل را کنار آن می‌بیند.'}</p>
    </div>
  );
  const errorBox = error && (
    <div
      role="alert"
      className={`flex items-start gap-2 p-3 rounded-xl text-[13px] leading-relaxed ${
        asked || candidates || serverPriceChange ? 'bg-[var(--brand-primary-soft)] text-[var(--text-primary)]' : 'bg-[var(--status-danger)]/10 text-[var(--status-danger)]'
      }`}
    >
      <AlertCircle aria-hidden className="size-4 mt-0.5 shrink-0" />
      <span className="flex-1">{error}</span>
      {asked && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void submit(asked === 'free' ? { zeroPriceConfirmed: true } : asked === 'receipts' ? { separateFromReceipts: true } : { separateFromReturns: true })}
          className="shrink-0 font-bold underline cursor-pointer disabled:opacity-60"
        >
          {asked === 'free' ? 'رایگان است؛ ثبت شود' : asked === 'receipts' ? 'خرید جداگانه است؛ ثبت شود' : 'برگشت جداگانه است؛ ثبت شود'}
        </button>
      )}
    </div>
  );
  const postLabel = !canPost ? 'فرستادن برای تأیید' : kind.isReturn ? 'ثبت برگشت' : 'ثبت فاکتور';
  const whichInvoice = candidates && (
    <div role="group" aria-label={`این کالا با کدام فاکتور ${kind.bought} شده بود؟`} className="space-y-2 text-[13px]">
      {candidates.length > 0 && <div className="font-semibold">{`این کالا با کدام فاکتور ${kind.bought} شده بود؟`}</div>}
      <div className="flex max-h-28 flex-wrap gap-2 overflow-y-auto">
        {candidates.map((c) => (
          <button
            key={c.id}
            type="button"
            disabled={busy}
            onClick={() => void submit({ originalInvoiceId: c.id })}
            className="px-3 min-h-9 rounded-full bg-[var(--bg-surface-muted)] tabular-nums cursor-pointer disabled:opacity-60"
          >
            {`${c.number}، ${jalaliDateLabel(c.issueDateIso)}`}
          </button>
        ))}
        <button type="button" disabled={busy} onClick={() => void submit({ withoutOriginalInvoice: true })} className="px-3 min-h-9 rounded-full border border-[var(--border-control)] cursor-pointer disabled:opacity-60">
          {type === 'purchase_return' ? 'در بریس فاکتور خرید ندارد؛ با فی نوشته‌شده ثبت شود' : 'هیچ‌کدام؛ با بهای فعلی ثبت شود'}
        </button>
      </div>
    </div>
  );
  const sheet = <Sheet title={kind.title} who={kind.sheetWho} total={kind.total} businessName={businessName} partyName={party?.name} lines={lines.map((l) => ({ key: l.key, name: l.product.name, qty: l.qty === null ? '—' : `${num(l.qty)} ${l.product.unit}`, amount: l.qty === null || l.unitPriceRial === null ? '—' : money(l.qty * l.unitPriceRial) }))} subtotalRial={subtotalRial} discountRial={discountRial ?? 0} payableRial={payableRial} dateLabel={jalaliDateLabel(today)} />;
  const empty = (
    <p className="py-10 text-center text-[13px] leading-7 text-[var(--text-secondary)]">
      دو حرف از نام کالا را بنویسید، یا بارکد بزنید.
      <br />
      {hasKeyboard() ? 'با Enter به فاکتور می‌آید و تعدادش را می‌نویسید.' : 'با لمس نامش به فاکتور می‌آید و تعدادش را می‌نویسید.'}
    </p>
  );
  const keptList = others.length > 0 && <KeptCopies copies={others} nameOf={nameOf} onResume={resume} onDiscard={setDiscarding} />;
  const captions = (
    <div aria-hidden className="hidden sm:flex items-center gap-3 px-3 pb-1 text-[12px] text-[var(--text-tertiary)]">
      <span className="w-6" />
      <span className="flex-1">کالا</span>
      <span className="w-[116px] text-center">تعداد</span>
      <span className="w-28 text-end">{type === 'purchase' ? 'فی خرید (تومان)' : usualSource === 'card' || usualSource === 'none' ? 'فی (تومان)' : `فی · ${SOURCE_FA[usualSource]}`}</span>
      <span className="w-28 text-end">جمع</span>
      <span className="w-8" />
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-stretch sm:items-center justify-center">
      <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} onClick={requestClose} className="scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <motion.div
        ref={panelRef}
        {...dialogProps}
        aria-labelledby={titleId}
        initial={reducedMotion ? false : { opacity: 0, y: 18, scale: 0.985 }}
        animate={{ opacity: 1, y: 0, scale: 1, transition: { type: 'spring', stiffness: 380, damping: 34 } }}
        style={{ boxShadow: 'var(--shadow-floating)' }}
        className="relative z-10 flex flex-col w-full h-dvh sm:h-[min(92vh,940px)] sm:max-w-[1180px] sm:rounded-[28px] overflow-hidden bg-[var(--bg-canvas)] sm:border border-[var(--border-hairline)] text-[var(--text-primary)]"
      >
        <header className="flex items-center gap-2 sm:gap-3 px-3 sm:px-5 h-14 shrink-0 frosted-surface border-b border-[var(--border-hairline)]">
          <button type="button" onClick={requestClose} aria-label="بستن" className="grid place-items-center size-9 rounded-full bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] cursor-pointer">
            <X aria-hidden className="size-4" />
          </button>
          <h2 id={titleId} className="text-[17px] font-bold whitespace-nowrap">
            {kind.title}
          </h2>
          <span className="text-[12px] text-[var(--text-secondary)] hidden sm:inline">{jalaliDateLabel(today)}</span>
          <span className="flex-1" />
          {lines.length > 0 && others.length > 0 && (
            <button type="button" onClick={() => setCopiesOpen(true)} className="inline-flex items-center gap-1.5 px-3 min-h-9 rounded-full bg-[var(--bg-surface-muted)] text-[13px] tabular-nums cursor-pointer">
              <History aria-hidden className="size-4 text-[var(--text-secondary)]" />
              <span className="hidden sm:inline">نیمه‌کاره‌ها</span>
              <span className="sm:hidden sr-only">نیمه‌کاره‌ها</span>
              {num(others.length)}
            </button>
          )}
          {lines.length > 0 && (
            <button type="button" onClick={() => setDiscarding('this')} aria-label="دور ریختن این فاکتور" title="دور ریختن این فاکتور" className="grid place-items-center size-9 rounded-full bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] hover:text-[var(--status-danger)] cursor-pointer">
              <Trash2 aria-hidden className="size-4" />
            </button>
          )}
          {warehouses.length > 1 && (
            <label className="flex min-w-0 items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
              <span className="hidden sm:inline whitespace-nowrap">{kind.warehouse}</span>
              <select
                aria-label="انبار"
                value={fromWarehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className="min-h-9 min-w-0 max-w-[9.5rem] sm:max-w-none truncate rounded-full bg-[var(--bg-surface-muted)] px-3 text-[13px] text-[var(--text-primary)] outline-none cursor-pointer"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </header>

        <div className="flex-1 min-h-0 flex">
          <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 pb-4 space-y-3">
            {!wide && (
              <div className="mt-4 rounded-2xl bg-[var(--bg-surface-solid)] p-3.5 space-y-2.5">
                {partyField}
                {partyFacts}
              </div>
            )}
            <div className={`sticky top-0 z-20 -mx-1 px-1 ${wide ? 'pt-4' : 'pt-3'} pb-1 bg-[var(--bg-canvas)]`}>{goods}</div>
            {lines.length > 0 ? (
              <div className="rounded-2xl bg-[var(--bg-surface-solid)] py-2">
                {captions}
                {rows}
              </div>
            ) : (
              <>
                {keptList}
                {empty}
              </>
            )}
            {!wide && (
              <div className="rounded-2xl bg-[var(--bg-surface-solid)] p-3.5 space-y-3">
                {payment}
                {sums}
                {priceAsk}
              </div>
            )}
          </div>
          {wide && (
          <aside className="flex w-[372px] shrink-0 flex-col gap-3 overflow-y-auto border-s border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 [&>*]:shrink-0">
            <div className="space-y-2.5">
              {partyField}
              {partyFacts}
            </div>
            {/* The preview gives way first: it takes what is left of the column and never pushes the sums out of sight. */}
            <button type="button" onClick={() => setSheetOpen(true)} aria-label="بزرگ دیدن پیش‌نمایش برگه" className="flex min-h-[150px] max-h-[360px] w-full flex-1 !shrink flex-col text-start rounded-2xl bg-[var(--bg-canvas)] p-3 cursor-zoom-in">
              <div className="mb-2 flex shrink-0 items-center justify-between text-[12px] text-[var(--text-tertiary)]">
                <span>پیش‌نمایش برگه</span>
                <Eye aria-hidden className="size-3.5" />
              </div>
              <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl">
                <div aria-hidden style={{ zoom: 0.6 }}>{sheet}</div>
                <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-8 bg-gradient-to-t from-[var(--bg-canvas)] to-transparent" />
              </div>
            </button>
            {payment}
            {sums}
            {priceAsk}
          </aside>
          )}
        </div>

        <footer className="shrink-0 frosted-surface border-t border-[var(--border-hairline)] px-4 sm:px-5 py-3 space-y-2.5">
          {errorBox}
          {origin && !error && (
            <p role="status" className="p-3 rounded-xl bg-[var(--brand-primary-soft)] text-[13px] leading-relaxed">
              {`فی و تخفیف از فاکتور خرید ${origin.number} گذاشته شد. جمع را ببینید؛ اگر درست است، دکمهٔ «${postLabel}» را دوباره بزنید.`}
            </p>
          )}
          {whichInvoice}
          {unansweredAt && (
            <div role="note" aria-label="ثبت بی‌پاسخ" className="flex items-start gap-2 p-3 rounded-xl text-[13px] leading-relaxed" style={{ backgroundColor: 'color-mix(in srgb, var(--status-warning) 14%, transparent)' }}>
              <AlertCircle aria-hidden className="size-4 mt-0.5 shrink-0 text-[var(--status-warning)]" />
              <span>{`پاسخ ثبت قبلی این فاکتور نرسید؛ شاید ثبت شده باشد. پیش از ثبت دوباره، فهرست ${kind.list} را نگاه کنید.`}</span>
            </div>
          )}
          <div className="flex items-center gap-3">
            <div className="min-w-0">
              <div className="text-[12px] text-[var(--text-secondary)]">{lines.length ? `${kind.total} (${num(lines.length)} قلم)` : kind.total}</div>
              <div className="text-[18px] sm:text-[20px] font-extrabold tabular-nums leading-7 whitespace-nowrap">
                {money(payableRial)}
                <span className="ms-1 text-[12px] font-normal text-[var(--text-secondary)]">تومان</span>
              </div>
            </div>
            <span className="flex-1" />
            {!wide && (
              <button type="button" onClick={() => setSheetOpen(true)} className="inline-flex items-center gap-1.5 px-3.5 min-h-11 rounded-full bg-[var(--bg-surface-muted)] text-[13px] cursor-pointer">
                <Eye aria-hidden className="size-4" />
                برگه
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void submit()}
              className="px-5 sm:px-6 min-h-11 whitespace-nowrap rounded-full bg-[var(--brand-primary)] text-[var(--text-on-brand)] text-[15px] font-bold cursor-pointer disabled:opacity-60"
            >
              {busy ? 'در حال ثبت…' : postLabel}
            </button>
          </div>
        </footer>

        {sheetOpen && (
          <div className="absolute inset-0 z-30 flex flex-col justify-end sm:justify-center sm:items-center bg-black/40" onClick={() => setSheetOpen(false)}>
            <div role="region" aria-label="پیش‌نمایش برگه" onClick={(e) => e.stopPropagation()} className="max-h-[82%] sm:w-[560px] overflow-y-auto rounded-t-[28px] sm:rounded-[24px] bg-[var(--bg-canvas)] p-3 pb-6 sm:pb-3">
              <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-control)]" />
              {sheet}
            </div>
          </div>
        )}
        {copiesOpen && others.length > 0 && (
          <div className="absolute inset-0 z-30 flex flex-col justify-end sm:justify-center sm:items-center bg-black/40" onClick={() => setCopiesOpen(false)}>
            <div onClick={(e) => e.stopPropagation()} className="max-h-[82%] sm:w-[520px] overflow-y-auto rounded-t-[28px] sm:rounded-[24px] bg-[var(--bg-canvas)] p-4 pb-6 sm:pb-4">
              <div aria-hidden className="mx-auto mb-3 h-1 w-10 rounded-full bg-[var(--border-control)] sm:hidden" />
              {keptList}
              <p className="mt-3 px-1 text-[12px] leading-6 text-[var(--text-secondary)]">فاکتوری که الان روی صفحه است هم نگه داشته می‌شود.</p>
            </div>
          </div>
        )}
        {discarding && (
          <QuestionDialog
            title={discarding === 'this' ? 'این فاکتور دور ریخته شود؟' : 'این فاکتور نیمه‌کاره دور ریخته شود؟'}
            backLabel={discarding === 'this' ? 'ادامهٔ نوشتن' : 'نگه دار'}
            proceedLabel="دور ریختن"
            onBack={() => setDiscarding(null)}
            onProceed={() => discard(discarding)}
          >
            {discarding === 'this'
              ? `${num(lines.length)} ردیفی که نوشته‌اید پاک می‌شود و برنمی‌گردد.`
              : `فاکتور نیمه‌کارهٔ «${nameOf(discarding)}» با ${num(discarding.lines.length)} قلم پاک می‌شود و برنمی‌گردد.`}
          </QuestionDialog>
        )}
        {leaveQuestion}
      </motion.div>
    </div>
  );
}

/** The invoices this person left half-written on this device: one tap takes any of them up again. */
function KeptCopies({
  copies, nameOf, onResume, onDiscard,
}: {
  copies: WorkingCopy[];
  nameOf: (copy: WorkingCopy) => string;
  onResume: (copy: WorkingCopy) => void;
  onDiscard: (copy: WorkingCopy) => void;
}) {
  return (
    <section aria-label="فاکتورهای نیمه‌کارهٔ من" className="space-y-1.5">
      <h3 className="px-1 text-[12px] font-semibold text-[var(--text-secondary)]">نیمه‌کاره‌های شما</h3>
      <ul className="rounded-2xl bg-[var(--bg-surface-solid)] py-1">
        {copies.map((copy) => {
          const name = nameOf(copy);
          const sumRial = copy.lines.reduce((sum, l) => sum + (l.qty ?? 0) * (l.unitPriceRial ?? 0), 0);
          return (
            <li key={copy.id} className="flex items-center gap-1 pe-2">
              <button
                type="button"
                aria-label={`ادامهٔ فاکتور نیمه‌کارهٔ ${name}`}
                onClick={() => onResume(copy)}
                className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2.5 text-start cursor-pointer hover:bg-[var(--bg-surface-muted)]"
              >
                <span aria-hidden className="grid place-items-center size-9 shrink-0 rounded-full bg-[var(--brand-primary-soft)] text-[var(--brand-primary)] font-bold">
                  {copy.partyId ? name.trim().slice(0, 1) : <UserRound className="size-4" />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-semibold">{name}</span>
                  <span className="block truncate text-[12px] text-[var(--text-secondary)] tabular-nums">
                    {`${num(copy.lines.length)} قلم، ${Number.isSafeInteger(sumRial) ? money(sumRial) : '—'} تومان، ${ageWords(copy.updatedAt)}`}
                  </span>
                </span>
                <span className="shrink-0 text-[13px] font-semibold text-[var(--brand-primary)]">ادامه</span>
              </button>
              <button
                type="button"
                aria-label={`دور ریختن فاکتور نیمه‌کارهٔ ${name}`}
                onClick={() => onDiscard(copy)}
                className="grid place-items-center size-11 sm:size-9 shrink-0 rounded-full text-[var(--text-tertiary)] hover:text-[var(--status-danger)] hover:bg-[var(--bg-surface-muted)] cursor-pointer"
              >
                <Trash2 aria-hidden className="size-4" />
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Chip({ tone, children }: { tone?: 'warning' | 'danger'; children: ReactNode }) {
  const color = tone === 'danger' ? 'var(--status-danger)' : tone === 'warning' ? 'var(--status-warning)' : undefined;
  return (
    <span
      className="inline-flex items-center px-2.5 min-h-7 rounded-full bg-[var(--bg-surface-muted)] tabular-nums"
      style={color ? { color, backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)` } : undefined}
    >
      {children}
    </span>
  );
}

/** What there is of the goods, in the fewest words that answer «can I sell this many?». */
function stockWords(places: StockPlaces, unit: string, wanted = 0): string {
  const short = wanted > places.free;
  const here = places.free > 0 ? `${short ? 'فقط ' : ''}${num(places.free)} ${unit}${short ? ' هست' : ''}` : 'تمام شده';
  const other = short || places.free === 0 ? places.elsewhere.map((p) => `${p.name} ${num(p.free)}`).join('، ') : '';
  return [here, other, places.onTheWay > 0 ? `${num(places.onTheWay)} در راه` : ''].filter(Boolean).join('، ');
}

/** For a document that brings goods in: what there is now, said as a fact and never as a limit. */
function onHandWords(places: StockPlaces, unit: string): string {
  return [places.free > 0 ? `موجودی ${num(places.free)} ${unit}` : 'موجودی ندارد', places.onTheWay > 0 ? `${num(places.onTheWay)} در راه` : ''].filter(Boolean).join('، ');
}

function LineRow({
  line, index, places, incoming, earned, note, sourceWords, pricePlaceholder, lot, animate, onQty, onPrice, onRemove, onDone,
}: {
  line: Line;
  /** What the goods cost and what the row earns; `null` for somebody who is not shown it. */
  earned: RowProfit | null;
  /** Something to know about the price of this row, in the place of what it earns. */
  note: { text: string; danger?: boolean } | null;
  /** Where the price came from, for a row whose price is not the usual one of this document. */
  sourceWords: string | null;
  pricePlaceholder: string;
  /** Goods kept by lot on a document that brings them in: the lot and the day it expires are asked in the row. */
  lot: { onLot: (lotNumber: string) => void; onExpiry: (expiryDateIso: string) => void } | null;
  index: number;
  places: StockPlaces | null;
  /** The goods come in: what is in stock is not a limit. */
  incoming: boolean;
  animate: boolean;
  onQty: (qty: number | null) => void;
  onPrice: (rial: number | null) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const { product, qty } = line;
  // A number that could not be read: the reason is said under the row, where a sentence fits.
  const [problems, setProblems] = useState<{ qty?: string; price?: string }>({});
  const short = !incoming && places !== null && (qty ?? 0) > places.free;
  const alarming = !incoming && (short || places?.level === 'out');
  const step = (by: number) => onQty(Math.max(1, (qty ?? 0) + by));
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    // Enter walks the row: the quantity, then the lot and its day where they are asked and still empty, then the next goods.
    const lotField = event.currentTarget.querySelector<HTMLInputElement>('[data-lot] input');
    const dayField = event.currentTarget.querySelector<HTMLInputElement>('[data-expiry] input');
    const next = event.target === lotField ? (line.expiryDateIso ? null : dayField) : event.target === dayField ? null : !line.lotNumber ? lotField : !line.expiryDateIso ? dayField : null;
    if (next) next.focus();
    else onDone();
  };
  return (
    <motion.div
      data-line={line.key}
      role="group"
      aria-label={`ردیف ${toPersianDigits(index)}: ${product.name}`}
      onKeyDown={onKey}
      initial={animate ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      className={`group flex flex-wrap ${lot || problems.qty || problems.price ? '' : 'sm:flex-nowrap'} items-center gap-x-3 gap-y-1.5 px-3 min-h-[46px] py-1 rounded-xl hover:bg-[var(--bg-surface-muted)] focus-within:bg-[var(--bg-surface-muted)] transition-colors`}
    >
      <span aria-hidden className="w-6 shrink-0 text-center text-[12px] text-[var(--text-tertiary)] tabular-nums">
        {toPersianDigits(index)}
      </span>
      <div className="min-w-0 flex-1 basis-[60%] sm:basis-0">
        <div className="truncate text-[14px] font-semibold leading-5">{product.name}</div>
        {(places || earned || note) && (
          <div data-row-words className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] leading-4 text-[var(--text-secondary)]">
            {places && (
              <span className="flex min-w-0 items-center gap-1.5" style={alarming ? { color: LEVEL_COLOR.out } : undefined}>
                <span aria-hidden className="size-1.5 rounded-full shrink-0" style={{ backgroundColor: LEVEL_COLOR[short ? 'out' : places.level] }} />
                <span className="truncate">{incoming ? onHandWords(places, product.unit) : stockWords(places, product.unit, qty ?? 0)}</span>
              </span>
            )}
            {earned && (
              <span className="shrink-0 tabular-nums" style={{ color: earned.belowCost ? LEVEL_COLOR.out : 'var(--text-tertiary)' }}>
                {costWords(earned)}
              </span>
            )}
            {note && (
              <span className="tabular-nums" style={{ color: note.danger ? LEVEL_COLOR.out : LEVEL_COLOR.low }}>
                {note.text}
              </span>
            )}
          </div>
        )}
      </div>
      <button type="button" onClick={onRemove} aria-label={`حذف ${product.name}`} className="sm:order-last grid place-items-center size-8 shrink-0 rounded-full text-[var(--text-tertiary)] sm:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-[var(--status-danger)] cursor-pointer">
        <X aria-hidden className="size-4" />
      </button>
      <span aria-hidden className="basis-full h-0 sm:hidden" />
      <div data-qty className="flex items-center w-[132px] sm:w-[116px] shrink-0 rounded-full bg-[var(--bg-surface-muted)] group-hover:bg-[var(--bg-surface-solid)] group-focus-within:bg-[var(--bg-surface-solid)]">
        <button type="button" onClick={() => step(-1)} disabled={(qty ?? 0) <= 1} aria-label={`یکی کمتر: ${product.name}`} className="grid place-items-center size-11 sm:size-9 shrink-0 rounded-full text-[var(--text-secondary)] disabled:opacity-30 cursor-pointer">
          <Minus aria-hidden className="size-3.5" />
        </button>
        <QuantityInput ariaLabel={`تعداد ${product.name}`} unit={product.unit} min={1} value={qty} onChange={onQty} onProblem={(qty) => setProblems((p) => ({ ...p, qty }))} className={`${BARE} text-center text-[14px] font-bold`} />
        <button type="button" onClick={() => step(1)} aria-label={`یکی بیشتر: ${product.name}`} className="grid place-items-center size-11 sm:size-9 shrink-0 rounded-full text-[var(--text-secondary)] cursor-pointer">
          <Plus aria-hidden className="size-3.5" />
        </button>
      </div>
      <div className="min-w-0 flex-1 sm:w-28 sm:flex-none">
        <MoneyInput ariaLabel={`فی ${product.name}`} valueRial={line.unitPriceRial} onChange={onPrice} onProblem={(price) => setProblems((p) => ({ ...p, price }))} placeholder={pricePlaceholder} className={`${BARE} text-end text-[14px]`} />
        {sourceWords && (
          <div className="text-end text-[12px] leading-3" style={{ color: line.source === 'none' ? LEVEL_COLOR.low : 'var(--text-tertiary)' }}>
            {sourceWords}
          </div>
        )}
      </div>
      <div className="min-w-20 sm:w-28 shrink-0 text-end text-[14px] font-bold tabular-nums">{line.unitPriceRial === null || qty === null ? '—' : money(qty * line.unitPriceRial)}</div>
      {problems.qty && (
        <p role="alert" className="order-last basis-full ps-9 pb-1 text-[12px] leading-5 text-[var(--status-danger)]">{`تعداد: ${problems.qty}`}</p>
      )}
      {problems.price && (
        <p role="alert" className="order-last basis-full ps-9 pb-1 text-[12px] leading-5 text-[var(--status-danger)]">{`فی: ${problems.price}`}</p>
      )}
      {lot && (
        <div className="order-last basis-full flex flex-wrap items-center gap-2 ps-9 pb-1 text-[12px] text-[var(--text-secondary)]">
          <span data-lot className="flex items-center gap-1.5 rounded-full bg-[var(--bg-surface-muted)] group-hover:bg-[var(--bg-surface-solid)] group-focus-within:bg-[var(--bg-surface-solid)] px-3 min-h-9">
            <span aria-hidden>لات</span>
            <input
              aria-label={`شماره لات ${product.name}`}
              placeholder="شماره"
              value={line.lotNumber ?? ''}
              onChange={(e) => lot.onLot(e.target.value)}
              className={`${BARE} w-28 text-[13px]`}
            />
          </span>
          <span data-expiry className="flex items-center gap-1.5 rounded-full bg-[var(--bg-surface-muted)] group-hover:bg-[var(--bg-surface-solid)] group-focus-within:bg-[var(--bg-surface-solid)] px-3 min-h-9">
            <span aria-hidden>انقضا</span>
            <DateInput ariaLabel={`تاریخ انقضای ${product.name}`} placeholder="۱۴۰۶/۰۱/۳۱" value={line.expiryDateIso ?? ''} onChange={lot.onExpiry} className={`${BARE} w-28 text-[13px]`} />
          </span>
        </div>
      )}
    </motion.div>
  );
}

/** Two letters, a code or a barcode; the answers say what there is and what it costs this customer. */
function GoodsSearch({
  products, inputRef, incoming, describe, onPick, onCreate,
}: {
  /** Given only where goods may be added from here, to somebody who may add them. Throws with the reason when refused; `false` when it waits to be sent. */
  onCreate?: (goods: NewGoodsDraft) => Promise<boolean>;
  products: Product[];
  /** The goods come in: what is in stock is said as a fact. */
  incoming: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  describe: (product: Product) => { places: StockPlaces | null; price: number | null; costRial: number | null };
  /** `scanned`: the whole code was typed, as a barcode reader does; the next one may follow at once. */
  onPick: (product: Product, scanned: boolean) => void;
}) {
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  const listId = useId();
  const [group, setGroup] = useState<{ by: GoodsGroups['by']; name: string } | null>(null);
  const [adding, setAdding] = useState<{ name: string; barcode: string } | null>(null);
  const index = useMemo(() => goodsIndex(products), [products]);
  const { goods: found, total, ofAll, groups, chosen } = useMemo(() => findGoods(index, typed, group), [index, typed, group]);
  const open = typed.trim().length > 0;
  // The arrows can go past what the box shows: the answer they are on is brought into view.
  useEffect(() => {
    if (open) document.getElementById(`${listId}-${at}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [open, at, listId]);
  const narrowTo = (name: string | null) => {
    setGroup(name && groups ? { by: groups.by, name } : null);
    setAt(0);
  };
  const pick = (product: Product) => {
    const code = normalizePersianText(typed);
    onPick(product, [product.sku, product.barcode].some((c) => c && normalizePersianText(String(c)) === code));
    setTyped('');
    setGroup(null);
    setAt(0);
  };
  const wanted = typed.trim().replace(/\s+/g, ' ');
  // Goods that are not in the list are offered after the ones that were found, and are all there is when none was.
  const offered = !!onCreate && wanted.length >= 2;
  const startAdding = () => {
    const digits = toAsciiDigits(wanted).replace(/\s/g, '');
    const isCode = /^\d{6,}$/.test(digits);
    setAdding({ name: isCode ? '' : wanted, barcode: isCode ? digits : '' });
  };
  const backToSearch = () => {
    setAdding(null);
    setTyped('');
    setGroup(null);
    setAt(0);
  };
  // The field is drawn again when the form goes; the next goods are typed without reaching for it.
  const wasAdding = useRef(false);
  useEffect(() => {
    if (wasAdding.current && !adding && hasKeyboard()) inputRef.current?.focus();
    wasAdding.current = !!adding;
  }, [adding, inputRef]);
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setAt((was) => Math.max(0, Math.min(found.length - (offered ? 0 : 1), was + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter' && found[at]) {
      event.preventDefault();
      pick(found[at]);
    } else if (event.key === 'Enter' && offered && at === found.length) {
      event.preventDefault();
      startAdding();
    } else if (event.key === 'Escape' && typed) {
      event.stopPropagation();
      setTyped('');
    }
  };
  if (adding && onCreate) {
    return (
      <NewGoods
        initial={adding}
        products={products}
        onPick={(product) => {
          onPick(product, false);
          backToSearch();
        }}
        onCreate={async (goods) => {
          const made = await onCreate(goods);
          if (made) backToSearch();
          return made;
        }}
        onCancel={backToSearch}
      />
    );
  }
  return (
    <div className="relative">
      <div
        className="flex items-center gap-2.5 h-12 px-4 rounded-2xl bg-[var(--bg-surface-solid)] shadow-[var(--shadow-resting)] focus-within:ring-2 focus-within:ring-[var(--brand-primary)]"
      >
        <Search aria-hidden className="size-[18px] shrink-0 text-[var(--text-secondary)]" />
        <input
          ref={inputRef}
          role="combobox"
          aria-label="جست‌وجوی کالا"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && (found[at] || (offered && at === found.length)) ? `${listId}-${at}` : undefined}
          placeholder="افزودن کالا: نام، کد یا بارکد"
          value={typed}
          onChange={(e) => {
            setTyped(e.target.value);
            setAt(0);
          }}
          onKeyDown={onKey}
          className={`${BARE} text-[15px]`}
        />
        <kbd aria-hidden className="hidden sm:block shrink-0 rounded-md bg-[var(--bg-surface-muted)] px-1.5 py-0.5 text-[12px] text-[var(--text-tertiary)]">
          Enter
        </kbd>
      </div>
      {open && (
        <div className="absolute inset-x-0 top-full z-30 mt-2 max-h-[min(440px,55vh)] overflow-y-auto rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1.5" style={{ boxShadow: 'var(--shadow-floating)' }}>
          {groups && (
            <div role="group" aria-label={groups.by === 'category' ? 'محدود کردن به دسته' : 'محدود کردن به برند'} className="flex items-center gap-1.5 overflow-x-auto px-1.5 pt-1 pb-2">
              {[{ name: null as string | null, label: `همه (${num(ofAll)})` }, ...groups.list.map((g) => ({ name: g.name as string | null, label: `${g.name} (${num(g.count)})` }))].map((chip) => (
                <button
                  key={chip.name ?? ''}
                  type="button"
                  aria-pressed={chip.name === chosen}
                  // The text stays where the person is typing: the press is taken before the field loses it.
                  onMouseDown={(e) => {
                    e.preventDefault();
                    narrowTo(chip.name);
                  }}
                  className={`shrink-0 whitespace-nowrap rounded-full px-3 min-h-11 sm:min-h-8 text-[13px] cursor-pointer ${
                    chip.name === chosen ? 'bg-[var(--brand-primary)] font-semibold text-[var(--text-on-brand)]' : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}
          <div id={listId} role="listbox" aria-label="کالاهای پیداشده">
            {found.map((product, i) => {
              const { places, price, costRial } = describe(product);
              return (
                <div
                  key={product.id}
                  id={`${listId}-${i}`}
                  role="option"
                  aria-selected={i === at}
                  onMouseEnter={() => setAt(i)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    pick(product);
                  }}
                  className={`flex items-center gap-3 px-3 min-h-[52px] rounded-xl cursor-pointer ${i === at ? 'bg-[var(--brand-primary-soft)]' : ''}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[14px] font-semibold">{product.name}</div>
                    <div className="truncate text-[12px] text-[var(--text-secondary)]">{[product.category, product.sku && toPersianDigits(product.sku)].filter(Boolean).join('، ')}</div>
                  </div>
                  {places && (
                    <span className="shrink-0 inline-flex items-center gap-1.5 text-[12px]" style={{ color: places.level === 'ok' ? 'var(--text-secondary)' : LEVEL_COLOR[places.level] }}>
                      <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: LEVEL_COLOR[places.level] }} />
                      {incoming ? onHandWords(places, product.unit) : stockWords(places, product.unit)}
                    </span>
                  )}
                  <span className="min-w-24 shrink-0 whitespace-nowrap text-end tabular-nums">
                    <span className="block text-[13px] font-bold">{price === null ? '—' : money(price)}</span>
                    {costRial !== null && <span className="block text-[12px] leading-4 text-[var(--text-tertiary)]">{`خرید ${money(costRial)}`}</span>}
                  </span>
                </div>
              );
            })}
            {offered && (
              <div
                id={`${listId}-${found.length}`}
                role="option"
                aria-label={`ساختن کالای تازه: ${wanted}`}
                aria-selected={at === found.length}
                onMouseEnter={() => setAt(found.length)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  startAdding();
                }}
                className={`flex items-center gap-2 px-3 min-h-[52px] rounded-xl cursor-pointer text-[14px] font-semibold text-[var(--brand-primary)] ${at === found.length ? 'bg-[var(--brand-primary-soft)]' : ''}`}
              >
                <Plus aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{`کالای تازه: «${wanted}»`}</span>
              </div>
            )}
          </div>
          {found.length === 0 && <p role="status" className="px-3 py-4 text-[13px] text-[var(--text-secondary)]">{`کالایی با «${typed.trim()}» پیدا نشد.`}</p>}
          {total > found.length && (
            <p role="status" className="px-3 pt-2 pb-2.5 text-[12px] leading-5 text-[var(--text-secondary)]">
              {`${num(total)} کالا پیدا شد؛ ${num(found.length)} تای اول آمده است. ${groups ? 'چند حرف دیگر بنویسید یا از بالا محدود کنید.' : 'چند حرف دیگر بنویسید.'}`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** What is asked about goods met for the first time on a purchase: the rest waits for their own page. */
export interface NewGoodsDraft {
  name: string;
  unit: string;
  category?: string;
  barcode?: string;
  unitPriceRial?: number;
}

/** Goods are added with a name and a unit. What they cost is the price written in this purchase. */
function NewGoods({
  initial, products, onPick, onCreate, onCancel,
}: {
  initial: { name: string; barcode: string };
  /** Those a name is looked for among, so the same goods are not made twice; and whose units are offered. */
  products: Product[];
  onPick: (product: Product) => void;
  onCreate: (goods: NewGoodsDraft) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [barcode, setBarcode] = useState(initial.barcode);
  // Read once as the form opens: the choices do not move under the hand.
  const [units] = useState(() => usedUnits(products));
  const [unit, setUnit] = useState('عدد');
  const [otherUnit, setOtherUnit] = useState(false);
  const [category, setCategory] = useState<string | null>(null);
  const [priceRial, setPriceRial] = useState<number | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [same, setSame] = useState<Product | null>(null);
  const [busy, setBusy] = useState(false);
  // Once it waits in the queue it is not sent again from here, or the same goods would be made twice.
  const [waiting, setWaiting] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  const guess = category ?? guessCategory(name, products);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || waiting) return;
    const cleanName = name.trim().replace(/\s+/g, ' ');
    const cleanUnit = unit.trim();
    setSame(null);
    if (cleanName.length < 2) return setProblem('نام کالا را بنویسید.');
    const twin = namesLike(cleanName, products).same;
    if (twin) {
      setSame(twin);
      return setProblem(`کالایی با همین نام هست (کد ${toPersianDigits(twin.sku)}). همان را بیاورید یا نام دیگری بنویسید.`);
    }
    if (!cleanUnit) return setProblem('واحد کالا را بنویسید.');
    setProblem(null);
    setBusy(true);
    try {
      const code = toAsciiDigits(barcode).trim();
      const made = await onCreate({ name: cleanName, unit: cleanUnit, ...(category ? { category } : {}), ...(code ? { barcode: code } : {}), ...(priceRial ? { unitPriceRial: priceRial } : {}) });
      if (!made) setWaiting(true);
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'ساخته نشد؛ دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };
  const field = 'h-11 w-full rounded-xl bg-[var(--bg-surface-muted)] px-3 text-[15px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:ring-2 focus:ring-[var(--brand-primary)]';
  const chip = (on: boolean) =>
    `min-h-11 sm:min-h-9 px-3.5 rounded-full text-[13px] cursor-pointer ${on ? 'bg-[var(--brand-primary)] font-semibold text-[var(--text-on-brand)]' : 'bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]'}`;
  // Each thing asked is named beside its field: a number that was typed still says what it is.
  const row = 'flex flex-wrap items-center gap-x-2 gap-y-1.5';
  const named = 'w-full sm:w-[4.5rem] shrink-0 text-[13px] text-[var(--text-secondary)]';
  return (
    <form aria-label="کالای تازه" onSubmit={(e) => void submit(e)} noValidate className="rounded-2xl bg-[var(--bg-surface-solid)] shadow-[var(--shadow-resting)] p-3 space-y-2.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 px-0.5">
        <span className="text-[14px] font-bold">کالای تازه</span>
        <span className="text-[12px] text-[var(--text-secondary)]">بهای خریدش همان قیمتی است که در این فاکتور می‌نویسید.</span>
      </div>
      <div className={row}>
        <span aria-hidden className={named}>نام</span>
        <input ref={nameRef} aria-label="نام کالا" placeholder="همان‌طور که روی فاکتور می‌آید" readOnly={waiting} value={name} onChange={(e) => setName(e.target.value)} className={`${field} min-w-0 flex-1`} />
      </div>
      {initial.barcode && (
        <div className={row}>
          <span aria-hidden className={named}>بارکد</span>
          <input aria-label="بارکد" inputMode="numeric" dir="ltr" readOnly={waiting} value={barcode} onChange={(e) => setBarcode(e.target.value)} className={`${field} min-w-0 flex-1 text-end tabular-nums`} />
        </div>
      )}
      <div className={row}>
        <span aria-hidden className={named}>واحد</span>
        <div role="radiogroup" aria-label="واحد" className="flex flex-wrap items-center gap-1.5">
          {[...units, null].map((choice) => {
            const on = choice === null ? otherUnit : !otherUnit && unit === choice;
            return (
              <button
                key={choice ?? ''}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={waiting}
                onClick={() => {
                  setOtherUnit(choice === null);
                  setUnit(choice ?? '');
                }}
                className={chip(on)}
              >
                {choice ?? 'واحد دیگر'}
              </button>
            );
          })}
        </div>
        {otherUnit && <input aria-label="واحد دیگر" autoFocus placeholder="مثلاً شاخه" readOnly={waiting} value={unit} onChange={(e) => setUnit(e.target.value)} className={`${field} !w-32`} />}
      </div>
      <div className={row}>
        <span aria-hidden className={named}>قیمت فروش</span>
        <MoneyInput ariaLabel="قیمت فروش، اختیاری" valueRial={priceRial} onChange={setPriceRial} disabled={waiting} placeholder="اختیاری" className={`${field} !w-40 text-end tabular-nums`} />
        <span aria-hidden className="text-[13px] text-[var(--text-secondary)]">تومان</span>
        {guess && (
          <button type="button" aria-pressed={category !== null} disabled={waiting} onClick={() => setCategory(category === null ? guess : null)} className={`${chip(category !== null)} ms-auto`}>
            {`دسته: ${guess}`}
          </button>
        )}
      </div>
      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-0.5 text-[13px] leading-relaxed text-[var(--status-danger)]">
          <span>{problem}</span>
          {same && (
            <button type="button" onClick={() => onPick(same)} className="px-3 min-h-11 sm:min-h-9 rounded-full bg-[var(--bg-surface-muted)] font-semibold text-[var(--brand-primary)] cursor-pointer">
              {`افزودن «${same.name}»`}
            </button>
          )}
        </div>
      )}
      {waiting && (
        <p role="status" className="px-0.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          آفلاین هستید: این کالا در صف ارسال ماند و پس از اتصال ساخته می‌شود. تا آن وقت نمی‌شود آن را در فاکتور آورد.
        </p>
      )}
      <div className="flex items-center gap-2 pt-0.5">
        {!waiting && (
          <button type="submit" disabled={busy} className="flex-1 min-h-11 rounded-full bg-[var(--brand-primary)] text-[var(--text-on-brand)] text-[14px] font-bold cursor-pointer disabled:opacity-60">
            {busy ? 'در حال ساختن…' : 'ساختن و افزودن'}
          </button>
        )}
        <button type="button" onClick={onCancel} disabled={busy} className={`px-4 min-h-11 rounded-full bg-[var(--bg-surface-muted)] text-[14px] cursor-pointer ${waiting ? 'flex-1' : ''}`}>
          {waiting ? 'باشد' : 'انصراف'}
        </button>
      </div>
    </form>
  );
}

/** The same phone however it was typed: «۰۹۱۲ ۱۱۱ ۲۲۳۳», «+98912…». Empty for what is too short to be one. */
const phoneKey = (value?: string) => {
  const digits = toAsciiDigits(value ?? '').replace(/\D/g, '');
  return digits.length >= 8 ? digits.slice(-10) : '';
};

function PartySearch({
  parties, balances, side, who, newWho, onPick, onCreate,
}: {
  parties: Party[];
  balances?: PartyBalanceSummary[];
  /** Those a document of this kind is usually written for come first; nobody is left out. */
  side: 'customer' | 'supplier';
  who: string;
  newWho: string;
  onPick: (id: string) => void;
  /** Given only to somebody who may add a customer. Throws with the reason when refused; `false` when it waits to be sent. */
  onCreate?: (party: { name: string; phone: string }) => Promise<boolean>;
}) {
  const [typed, setTyped] = useState('');
  const [adding, setAdding] = useState<{ name: string; phone: string } | null>(null);
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const other = side === 'customer' ? 'supplier' : 'customer';
  const index = useMemo(
    () =>
      [...parties]
        .sort((a, b) => Number(a.type === other) - Number(b.type === other))
        .map((party) => ({ party, text: normalizePersianText(`${party.name} ${party.phone ?? ''}`) })),
    [parties, other]
  );
  const found = useMemo(() => {
    const words = normalizePersianText(typed).split(' ').filter(Boolean);
    return index.filter((entry) => words.every((w) => entry.text.includes(w))).slice(0, 7).map((entry) => entry.party);
  }, [index, typed]);
  const owed = (id: string) => (side === 'customer' ? balances?.find((b) => b.partyId === id)?.netReceivableRial ?? 0 : 0);
  const wanted = typed.trim();
  // Somebody new is offered after the customers that were found, and is all there is when nobody was.
  const offered = !!onCreate && wanted.length >= 2;
  const startAdding = () => {
    const digits = toAsciiDigits(wanted).replace(/[\s\-()+]/g, '');
    const isPhone = /^\d{4,}$/.test(digits);
    setAdding({ name: isPhone ? '' : wanted, phone: isPhone ? digits : '' });
    setOpen(false);
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      setAt((was) => Math.max(0, Math.min(found.length - (offered ? 0 : 1), was + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter' && open && found[at]) {
      event.preventDefault();
      onPick(found[at].id);
    } else if (event.key === 'Enter' && open && offered && at === found.length) {
      event.preventDefault();
      startAdding();
    } else if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
    }
  };
  if (adding && onCreate) {
    return (
      <NewCustomer
        initial={adding}
        who={who}
        newWho={newWho}
        customers={parties.filter((p) => p.type !== other)}
        onPick={onPick}
        onCreate={onCreate}
        onCancel={() => {
          setAdding(null);
          setTyped('');
        }}
      />
    );
  }
  return (
    <div className="relative">
      <div className="flex items-center gap-2.5 h-11 px-3 rounded-xl bg-[var(--bg-surface-muted)] focus-within:ring-2 focus-within:ring-[var(--brand-primary)]">
        <UserRound aria-hidden className="size-[18px] shrink-0 text-[var(--text-secondary)]" />
        <input
          ref={input}
          role="combobox"
          aria-label={who}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && (found[at] || (offered && at === found.length)) ? `${listId}-${at}` : undefined}
          placeholder={`${who}: نام یا شماره`}
          value={typed}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onChange={(e) => {
            setTyped(e.target.value);
            setOpen(true);
            setAt(0);
          }}
          onKeyDown={onKey}
          className={`${BARE} text-[15px]`}
        />
      </div>
      {open && (
        <div className="absolute inset-x-0 top-full z-30 mt-2 rounded-2xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] p-1.5" style={{ boxShadow: 'var(--shadow-floating)' }}>
          <div id={listId} role="listbox" aria-label={side === 'customer' ? 'مشتریان' : 'تأمین‌کنندگان'}>
            {found.map((party, i) => (
              <div
                key={party.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                onMouseEnter={() => setAt(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  onPick(party.id);
                }}
                className={`flex items-center gap-3 px-3 min-h-11 rounded-xl cursor-pointer ${i === at ? 'bg-[var(--brand-primary-soft)]' : ''}`}
              >
                <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{party.name}</span>
                {party.type === other && <span className="shrink-0 rounded-full bg-[var(--bg-surface-muted)] px-2 py-0.5 text-[12px] text-[var(--text-secondary)]">{other === 'supplier' ? 'تأمین‌کننده' : 'مشتری'}</span>}
                {owed(party.id) > 0 && <span className="shrink-0 text-[12px] text-[var(--text-secondary)] tabular-nums">{`بدهی ${money(owed(party.id))}`}</span>}
                <span className="shrink-0 text-[12px] text-[var(--text-tertiary)] tabular-nums">{party.phone ? toPersianDigits(party.phone) : ''}</span>
              </div>
            ))}
            {offered && (
              <div
                id={`${listId}-${found.length}`}
                role="option"
                aria-label={`ساختن ${newWho}: ${wanted}`}
                aria-selected={at === found.length}
                onMouseEnter={() => setAt(found.length)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  startAdding();
                }}
                className={`flex items-center gap-2 px-3 min-h-11 rounded-xl cursor-pointer text-[14px] font-semibold text-[var(--brand-primary)] ${at === found.length ? 'bg-[var(--brand-primary-soft)]' : ''}`}
              >
                <Plus aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{`${newWho}: «${wanted}»`}</span>
              </div>
            )}
          </div>
          {found.length === 0 && <p role="status" className="px-3 py-3 text-[13px] text-[var(--text-secondary)]">{`${who === 'مشتری' ? 'مشتری‌ای' : 'تأمین‌کننده‌ای'} با «${wanted}» پیدا نشد.`}</p>}
        </div>
      )}
    </div>
  );
}

/** A customer is added with a name and, if there is one, a phone. Everything else waits for their own page. */
function NewCustomer({
  initial, who, newWho, customers, onPick, onCreate, onCancel,
}: {
  initial: { name: string; phone: string };
  who: string;
  newWho: string;
  /** Those a phone is looked for among, so the same one is not made twice. */
  customers: Party[];
  onPick: (id: string) => void;
  onCreate: (party: { name: string; phone: string }) => Promise<boolean>;
  onCancel: () => void;
}) {
  // Once it has gone to the server it is not sent again from here, or the same customer would be made twice.
  const [sent, setSent] = useState<'made' | 'waiting' | null>(null);
  const [name, setName] = useState(initial.name);
  const [phone, setPhone] = useState(initial.phone);
  const [problem, setProblem] = useState<string | null>(null);
  const [same, setSame] = useState<Party | null>(null);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  // The name came from what was typed in the search, so the phone is what is left to write.
  useEffect(() => (initial.name ? phoneRef : nameRef).current?.focus(), [initial.name]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || sent) return;
    const cleanName = name.trim().replace(/\s+/g, ' ');
    const digits = toAsciiDigits(phone).replace(/[\s\-()+]/g, '');
    setSame(null);
    if (cleanName.length < 2) return setProblem(`نام ${who} را بنویسید.`);
    if (digits && !/^\d{8,13}$/.test(digits)) return setProblem('این شماره کامل نیست؛ شمارهٔ کامل را بنویسید یا خالی بگذارید.');
    const owner = digits ? customers.find((p) => phoneKey(p.phone) === phoneKey(digits)) : undefined;
    if (owner) {
      setSame(owner);
      return setProblem(`این شماره برای «${owner.name}» ثبت است.`);
    }
    setProblem(null);
    setBusy(true);
    try {
      setSent((await onCreate({ name: cleanName, phone: digits })) ? 'made' : 'waiting');
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'ساخته نشد؛ دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };
  const field = 'h-11 w-full rounded-xl bg-[var(--bg-surface-solid)] px-3 text-[15px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] focus:ring-2 focus:ring-[var(--brand-primary)]';
  return (
    <form aria-label={newWho} onSubmit={(e) => void submit(e)} noValidate className="rounded-2xl bg-[var(--bg-surface-muted)] p-3 space-y-2">
      <div className="flex items-baseline justify-between gap-2 px-0.5">
        <span className="text-[14px] font-bold">{newWho}</span>
        <span className="text-[12px] text-[var(--text-secondary)]">بقیه را بعداً در پرونده‌اش کامل کنید</span>
      </div>
      <input ref={nameRef} aria-label={`نام ${who}`} placeholder={who === 'مشتری' ? 'نام مشتری یا فروشگاه' : 'نام تأمین‌کننده یا شرکت'} readOnly={!!sent} value={name} onChange={(e) => setName(e.target.value)} className={field} />
      <input ref={phoneRef} aria-label="موبایل (اختیاری)" placeholder="موبایل (اختیاری)" inputMode="tel" dir="ltr" readOnly={!!sent} value={phone} onChange={(e) => setPhone(e.target.value)} className={`${field} text-end tabular-nums`} />
      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-0.5 text-[13px] leading-relaxed text-[var(--status-danger)]">
          <span>{problem}</span>
          {same && (
            <button type="button" onClick={() => onPick(same.id)} className="px-3 min-h-9 rounded-full bg-[var(--bg-surface-solid)] font-semibold text-[var(--brand-primary)] cursor-pointer">
              {`انتخاب «${same.name}»`}
            </button>
          )}
        </div>
      )}
      {sent && (
        <p role="status" className="px-0.5 text-[13px] leading-relaxed text-[var(--text-secondary)]">
          {sent === 'made'
            ? `${who} ساخته شد و همین حالا در فهرست می‌آید.`
            : `آفلاین هستید: این ${who} در صف ارسال ماند و پس از اتصال ساخته می‌شود. تا آن وقت نمی‌شود برایش فاکتور نوشت.`}
        </p>
      )}
      <div className="flex items-center gap-2 pt-0.5">
        <button type="submit" disabled={busy || !!sent} className="flex-1 min-h-11 rounded-full bg-[var(--brand-primary)] text-[var(--text-on-brand)] text-[14px] font-bold cursor-pointer disabled:opacity-60">
          {sent === 'made' ? 'ساخته شد ✓' : sent ? 'در صف ارسال' : busy ? 'در حال ساختن…' : 'ساختن و انتخاب'}
        </button>
        <button type="button" onClick={onCancel} disabled={busy} className="px-4 min-h-11 rounded-full bg-[var(--bg-surface-solid)] text-[14px] cursor-pointer">
          {sent ? 'باشد' : 'انصراف'}
        </button>
      </div>
    </form>
  );
}
