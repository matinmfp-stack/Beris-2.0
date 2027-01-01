import { useContext, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { AlertCircle, Eye, EyeOff, Minus, Plus, Search, ShoppingBasket, UserRound, X } from 'lucide-react';
import { computeInvoiceTotals, validateSayadId } from '../../engine/accounting.ts';
import { invoiceConfirmPermissions } from '../../engine/authorization.ts';
import { defaultWarehouse, goodsIndex, invoiceProfit, priceFor, rowProfit, searchGoods, stockPlaces, usualBasket, type PriceSource, type RowProfit, type StockPlaces } from '../../engine/invoiceDraft.ts';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../../engine/jalali.ts';
import { applyBasisPoints, formatToman } from '../../engine/money.ts';
import { formatBpsFa, normalizePersianText, toPersianDigits } from '../../engine/persian.ts';
import type { InvoiceRecord, Party, PartyBalanceSummary, Product, StockClaimRow, WarehouseStockRow } from '../../engine/types.ts';
import { useWorkspaceContext } from '../../contexts/WorkspaceContext.tsx';
import { MoneyInput } from '../forms/MoneyInput.tsx';
import { QuantityInput } from '../forms/QuantityInput.tsx';
import { SaleCreditContext } from '../os/SaleCreditLine.tsx';
import { useFormDialog } from '../os/useFormDialog.tsx';

/** `paper`: the sheet itself is what is typed in. `desk`: rows to work in, with the sheet shown beside them. */
export type InvoiceDesign = 'paper' | 'desk';
type PaymentMode = 'credit' | 'cash' | 'bank' | 'check';

interface Line {
  key: string;
  product: Product;
  qty: number | null;
  unitPriceRial: number | null;
  /** `typed`: somebody changed the price by hand, so choosing another customer leaves it alone. */
  source: PriceSource | 'typed';
}

const SOURCE_FA: Record<Line['source'], string> = {
  card: 'قیمت کارت کالا',
  wholesale: 'قیمت عمده',
  institutional: 'قیمت سازمانی',
  vip: 'قیمت ویژه',
  last_cost: 'آخرین بهای خرید',
  typed: 'دستی',
  none: 'قیمت ندارد',
};
const PAYMENT_FA: Record<PaymentMode, string> = { credit: 'نسیه', cash: 'نقد', bank: 'کارت یا حواله', check: 'چک' };
const LEVEL_COLOR: Record<StockPlaces['level'], string> = { ok: 'var(--status-success)', low: 'var(--status-warning)', out: 'var(--status-danger)' };
const num = (n: number) => toPersianDigits(n.toLocaleString('en-US'));
const money = (rial: number) => formatToman(rial, { withUnit: false });
const BARE = 'w-full bg-transparent border-0 outline-none text-[var(--text-primary)] tabular-nums placeholder:text-[var(--text-tertiary)]';

const HIDE_COST_KEY = 'beris.invoice_hide_cost';
/** «خرید ۷۰٬۰۰۰ · سود ۲۶٪», or the warning that replaces it on a row priced under its cost. */
const costWords = (earned: RowProfit) =>
  earned.belowCost ? `زیر قیمت خرید (${money(earned.costRial)})` : [`خرید ${money(earned.costRial)}`, earned.marginPct === null ? '' : `سود ${num(earned.marginPct)}٪`].filter(Boolean).join(' · ');

let lineCount = 0;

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

export function InvoiceEditor({
  design,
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
}: {
  design: InvoiceDesign;
  parties: Party[];
  products: Product[];
  warehouseStock?: WarehouseStockRow[];
  stockClaims?: StockClaimRow[];
  invoices: InvoiceRecord[];
  partyBalances?: PartyBalanceSummary[];
  businessName: string;
  initialPartyId?: string;
  onClose: () => void;
  /** Answers `false` when nothing was saved and the form should stay open. */
  onSubmitInvoice: (payload: Record<string, unknown>, info?: { grandTotalRial: number }) => Promise<void | false>;
}) {
  const type = 'sale' as const;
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
  const [cheque, setCheque] = useState({ sayadId: '', serialNumber: '', bankName: '' });
  const [error, setError] = useState<string | null>(null);
  const [freeAsked, setFreeAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);

  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({ open: true, panelRef, onClose, busy });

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
  const showCost = mayCost && !costHidden;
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

  const dueDays = typedDueDays === undefined ? party?.paymentTermsDays ?? 30 : typedDueDays;
  const subtotalRial = lines.reduce((sum, l) => sum + (l.qty ?? 0) * (l.unitPriceRial ?? 0), 0);
  const contractBps = party?.contractDiscountBps ?? 0;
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
  }, [complete, lines, subtotalRial, discountRial, partyId, today, dueDays, paymentMode]);
  const payableRial = totals?.grandTotalRial ?? Math.max(0, subtotalRial - (discountRial ?? 0));
  const usualSource: Line['source'] = party?.pricingTier && party.pricingTier !== 'standard' ? party.pricingTier : 'card';
  const owes = partyId && totals && credit ? credit.creditOf({ type, partyId, remainingCreditRial: totals.remainingCreditRial }) : null;
  const overdueDays = partyBalances?.find((b) => b.partyId === partyId)?.maxOverdueDays ?? 0;
  const basket = useMemo(() => (partyId ? usualBasket(invoices, partyId, type) : []), [invoices, partyId]);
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
    const next = parties.find((p) => p.id === id);
    // Prices nobody typed follow the customer: a wholesale customer gets the wholesale price.
    setLines((was) => was.map((l) => (l.source === 'typed' ? l : { ...l, ...(({ rial, source }) => ({ unitPriceRial: rial, source }))(priceFor(l.product, next, type)) })));
  };

  const submit = async (answer: { zeroPriceConfirmed?: true } = {}) => {
    setError(null);
    setFreeAsked(false);
    if (!partyId) return setError('مشتری را انتخاب کنید.');
    if (!lines.length) return setError('دست‌کم یک کالا به فاکتور اضافه کنید.');
    const unfinished = lines.find((l) => l.qty === null || l.unitPriceRial === null);
    if (unfinished) return setError(`${unfinished.qty === null ? 'تعداد' : 'فی'} «${unfinished.product.name}» را بنویسید.`);
    const timed = paymentMode === 'credit' || paymentMode === 'check';
    if (dueDays === null && timed) return setError('مهلت تسویه را به روز بنویسید.');
    if (!totals) return setError('جمع این فاکتور حساب نشد؛ تعداد، فی و تخفیف را بازبینی کنید.');
    const free = lines.filter((l) => l.unitPriceRial === 0).map((l) => `«${l.product.name}»`).join('، ');
    if (free && !answer.zeroPriceConfirmed) {
      setFreeAsked(true);
      return setError(`فی ${free} صفر است. اگر رایگان نیست، مبلغ آن را بنویسید.`);
    }
    const sayad = validateSayadId(cheque.sayadId);
    if (paymentMode === 'check' && (!sayad.valid || !cheque.serialNumber.trim() || !cheque.bankName.trim()))
      return setError(sayad.message ?? 'شماره سریال و نام بانک چک را وارد کنید.');
    setBusy(true);
    try {
      const total = totals.grandTotalRial;
      const saved = await onSubmitInvoice(
        {
          type,
          partyId,
          issueDateIso: today,
          dueDateIso: addDaysIso(today, timed ? dueDays ?? 0 : 0),
          lines: lines.map((l) => ({ productId: l.product.id, description: l.product.name, qty: l.qty, unit: l.product.unit, unitPriceRial: l.unitPriceRial ?? 0 })),
          ...(fromWarehouseId ? { warehouseId: fromWarehouseId } : {}),
          invoiceDiscountRial: totals.invoiceDiscountRial,
          paidCashRial: paymentMode === 'cash' ? total : 0,
          paidBankRial: paymentMode === 'bank' ? total : 0,
          paidCheckRial: paymentMode === 'check' ? total : 0,
          ...(paymentMode === 'check'
            ? { cheque: { sayadId: sayad.normalized, serialNumber: cheque.serialNumber.trim(), bankName: cheque.bankName.trim(), dueDateIso: addDaysIso(today, dueDays ?? 0) } }
            : {}),
          confirmNow: canPost,
          ...(free ? { zeroPriceConfirmed: true } : {}),
        },
        { grandTotalRial: total }
      );
      if (saved !== false) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ثبت نشد؛ دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };

  // ── pieces both designs are made of ──────────────────────────────────────────────────────────────────────────────
  const goods = (
    <GoodsSearch
      inputRef={searchRef}
      products={products}
      big={design === 'desk'}
      describe={(p) => ({ places: placesOf(p), price: priceFor(p, party, type).rial, costRial: showCost ? rowProfit(p, null, null)?.costRial ?? null : null })}
      onPick={(product, scanned) => add(product, 1, !scanned)}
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
          {[party.phone && toPersianDigits(party.phone), party.pricingTier && party.pricingTier !== 'standard' ? SOURCE_FA[party.pricingTier] : ''].filter(Boolean).join(' · ') || 'مشتری'}
        </div>
      </div>
      <button type="button" onClick={() => setPartyId('')} className="shrink-0 px-3 min-h-9 rounded-full text-[13px] text-[var(--brand-primary)] hover:bg-[var(--brand-primary-soft)] cursor-pointer">
        تغییر
      </button>
    </div>
  ) : (
    <PartySearch parties={parties} balances={partyBalances} onPick={chooseParty} />
  );
  const partyFacts = party && (owes || overdueDays > 0 || basketLeft.length > 1) && (
    <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
      {owes && owes.owedNowRial !== null && (
        <Chip>{owes.owedNowRial < 0 ? `بستانکار ${money(-owes.owedNowRial)}` : owes.owedNowRial > 0 ? `بدهی ${money(owes.owedNowRial)} تومان` : 'بدهی ندارد'}</Chip>
      )}
      {owes && owes.limitRial > 0 && <Chip tone={owes.overByRial > 0 ? 'danger' : undefined}>{owes.overByRial > 0 ? `${money(owes.overByRial)} بالاتر از سقف نسیه` : `سقف نسیه ${money(owes.limitRial)}`}</Chip>}
      {overdueDays > 0 && <Chip tone="warning">{`${num(overdueDays)} روز معوق`}</Chip>}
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
      plain={design === 'paper'}
      places={placesOf(line.product)}
      earned={showCost ? rowProfit(line.product, line.qty, line.unitPriceRial) : null}
      usualSource={usualSource}
      animate={!reducedMotion}
      onQty={(qty) => change(line.key, { qty })}
      onPrice={(unitPriceRial) => change(line.key, { unitPriceRial, source: 'typed' })}
      onRemove={() => setLines((was) => was.filter((l) => l.key !== line.key))}
      onDone={() => searchRef.current?.focus()}
    />
  ));
  const payment = (
    <div className="space-y-2.5">
      <div role="radiogroup" aria-label="نحوه تسویه" className="grid grid-cols-4 p-1 rounded-[14px] bg-[var(--bg-surface-muted)]">
        {(Object.keys(PAYMENT_FA) as PaymentMode[]).map((mode) => (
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
            <span className="text-[var(--text-secondary)]">{`روز · ${jalaliDateLabel(addDaysIso(today, dueDays ?? 0))}`}</span>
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
      {mayCost && lines.length > 0 && (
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
              {earned ? [money(earned.profitRial), earned.marginPct === null ? '' : `${num(earned.marginPct)}٪`].filter(Boolean).join(' · ') : 'نامشخص'}
            </dd>
          )}
        </div>
      )}
      {earned && earned.belowCost > 0 && <div className="text-[12px]" style={{ color: LEVEL_COLOR.out }}>{`${num(earned.belowCost)} ردیف زیر قیمت خرید است`}</div>}
    </dl>
  );
  const errorBox = error && (
    <div role="alert" className="flex items-start gap-2 p-3 rounded-xl bg-[var(--status-danger)]/10 text-[var(--status-danger)] text-[13px] leading-relaxed">
      <AlertCircle aria-hidden className="size-4 mt-0.5 shrink-0" />
      <span className="flex-1">{error}</span>
      {freeAsked && (
        <button type="button" onClick={() => void submit({ zeroPriceConfirmed: true })} className="shrink-0 font-bold underline cursor-pointer">
          رایگان است؛ ثبت شود
        </button>
      )}
    </div>
  );
  const used = owes && owes.limitRial > 0 && owes.owedNowRial !== null ? Math.max(0, owes.owedNowRial + owes.addsRial) / owes.limitRial : null;
  const creditBar = used !== null && (
    <div className="space-y-1">
      <div className="h-1.5 rounded-full bg-[var(--bg-surface-muted)] overflow-hidden">
        <div className="h-full rounded-full transition-[width]" style={{ width: `${Math.min(100, Math.round(used * 100))}%`, backgroundColor: used > 1 ? LEVEL_COLOR.out : used > 0.8 ? LEVEL_COLOR.low : 'var(--brand-primary)' }} />
      </div>
      <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">{`با این فاکتور ${num(Math.round(used * 100))}٪ از سقف نسیه پر می‌شود`}</div>
    </div>
  );
  const sheet = <Sheet businessName={businessName} party={party} lines={lines} subtotalRial={subtotalRial} discountRial={discountRial ?? 0} payableRial={payableRial} dateLabel={jalaliDateLabel(today)} />;
  const empty = (
    <p className="py-10 text-center text-[13px] leading-7 text-[var(--text-secondary)]">
      دو حرف از نام کالا را بنویسید، یا بارکد بزنید.
      <br />
      با Enter به فاکتور می‌آید و تعدادش را می‌نویسید.
    </p>
  );
  const captions = (
    <div aria-hidden className="hidden sm:flex items-center gap-3 px-3 pb-1 text-[12px] text-[var(--text-tertiary)]">
      <span className="w-6" />
      <span className="flex-1">کالا</span>
      <span className="w-[116px] text-center">تعداد</span>
      <span className="w-28 text-end">{usualSource === 'card' ? 'فی (تومان)' : `فی · ${SOURCE_FA[usualSource]}`}</span>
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
        className={`relative z-10 flex flex-col w-full h-dvh sm:h-[min(92vh,940px)] ${
          design === 'desk' ? 'sm:max-w-[1180px]' : 'sm:max-w-[920px]'
        } sm:rounded-[28px] overflow-hidden bg-[var(--bg-canvas)] sm:border border-[var(--border-hairline)] text-[var(--text-primary)]`}
      >
        <header className="flex items-center gap-3 px-4 sm:px-5 h-14 shrink-0 frosted-surface border-b border-[var(--border-hairline)]">
          <button type="button" onClick={requestClose} aria-label="بستن" className="grid place-items-center size-9 rounded-full bg-[var(--bg-surface-muted)] text-[var(--text-secondary)] cursor-pointer">
            <X aria-hidden className="size-4" />
          </button>
          <h2 id={titleId} className="text-[17px] font-bold">
            فاکتور فروش
          </h2>
          <span className="text-[12px] text-[var(--text-secondary)] hidden sm:inline">{jalaliDateLabel(today)}</span>
          <span className="flex-1" />
          {warehouses.length > 1 && (
            <label className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
              از انبار
              <select
                aria-label="انبار"
                value={fromWarehouseId}
                onChange={(e) => setWarehouseId(e.target.value)}
                className="min-h-9 rounded-full bg-[var(--bg-surface-muted)] px-3 text-[13px] text-[var(--text-primary)] outline-none cursor-pointer"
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

        {design === 'paper' ? (
          <div className="flex-1 overflow-y-auto px-3 sm:px-8 py-4 sm:py-7">
            <div className="mx-auto max-w-[780px] rounded-[20px] bg-[var(--bg-surface-solid)] px-4 sm:px-9 py-6 sm:py-8 shadow-[var(--shadow-resting)]">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-[20px] font-extrabold">{businessName}</div>
                  <div className="mt-1 text-[12px] text-[var(--text-secondary)]">{`فاکتور فروش · ${jalaliDateLabel(today)}`}</div>
                </div>
                <div className="text-[12px] text-[var(--text-tertiary)] text-end leading-5">
                  شماره
                  <br />
                  پس از ثبت
                </div>
              </div>
              <div className="mt-6 space-y-2.5">
                <div className="text-[12px] text-[var(--text-tertiary)]">خریدار</div>
                {partyField}
                {partyFacts}
                {creditBar}
              </div>
              <div className="mt-7">
                {lines.length > 0 && captions}
                <div>{rows}</div>
                <div className="mt-2">{goods}</div>
                {lines.length === 0 && empty}
              </div>
              {lines.length > 0 && (
                <div className="mt-8 grid sm:grid-cols-2 gap-6 items-end">
                  {payment}
                  <div className="space-y-2">
                    {sums}
                    <div className="flex items-baseline justify-between pt-2 border-t border-[var(--border-hairline)]">
                      <span className="text-[13px] font-bold">قابل پرداخت</span>
                      <span className="text-[22px] font-extrabold tabular-nums">{money(payableRial)}<span className="ms-1 text-[12px] font-normal text-[var(--text-secondary)]">تومان</span></span>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex-1 min-h-0 flex">
            <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-5 pb-4 space-y-3">
              {!wide && (
                <div className="mt-4 rounded-2xl bg-[var(--bg-surface-solid)] p-3.5 space-y-2.5">
                  {partyField}
                  {partyFacts}
                  {creditBar}
                </div>
              )}
              <div className={`sticky top-0 z-20 -mx-1 px-1 ${wide ? 'pt-4' : 'pt-3'} pb-1 bg-[var(--bg-canvas)]`}>{goods}</div>
              {lines.length > 0 ? (
                <div className="rounded-2xl bg-[var(--bg-surface-solid)] py-2">
                  {captions}
                  {rows}
                </div>
              ) : (
                empty
              )}
              {!wide && (
                <div className="rounded-2xl bg-[var(--bg-surface-solid)] p-3.5 space-y-3">
                  {payment}
                  {sums}
                </div>
              )}
            </div>
            {wide && (
            <aside className="flex w-[372px] shrink-0 flex-col gap-3 overflow-y-auto border-s border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 [&>*]:shrink-0">
              <div className="space-y-2.5">
                {partyField}
                {partyFacts}
                {creditBar}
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
            </aside>
            )}
          </div>
        )}

        <footer className="shrink-0 frosted-surface border-t border-[var(--border-hairline)] px-4 sm:px-5 py-3 space-y-2.5">
          {errorBox}
          <div className="flex items-center gap-3">
            <div className="min-w-0">
              <div className="text-[12px] text-[var(--text-secondary)]">{lines.length ? `قابل پرداخت · ${num(lines.length)} قلم` : 'قابل پرداخت'}</div>
              <div className="text-[18px] sm:text-[20px] font-extrabold tabular-nums leading-7 whitespace-nowrap">
                {money(payableRial)}
                <span className="ms-1 text-[12px] font-normal text-[var(--text-secondary)]">تومان</span>
              </div>
            </div>
            <span className="flex-1" />
            {design === 'desk' && !wide && (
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
              {busy ? 'در حال ثبت…' : canPost ? 'ثبت فاکتور' : 'فرستادن برای تأیید'}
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
        {leaveQuestion}
      </motion.div>
    </div>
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
  return [here, other, places.onTheWay > 0 ? `${num(places.onTheWay)} در راه` : ''].filter(Boolean).join(' · ');
}

function LineRow({
  line, index, places, earned, usualSource, plain, animate, onQty, onPrice, onRemove, onDone,
}: {
  line: Line;
  /** What the goods cost and what the row earns; `null` for somebody who is not shown it. */
  earned: RowProfit | null;
  /** The price most rows carry for this customer; only a row that differs says where its price came from. */
  usualSource: Line['source'];
  index: number;
  places: StockPlaces | null;
  /** On the sheet the rows carry no tile of their own. */
  plain: boolean;
  animate: boolean;
  onQty: (qty: number | null) => void;
  onPrice: (rial: number | null) => void;
  onRemove: () => void;
  onDone: () => void;
}) {
  const { product, qty } = line;
  const short = places !== null && (qty ?? 0) > places.free;
  const step = (by: number) => onQty(Math.max(1, (qty ?? 0) + by));
  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      onDone();
    }
  };
  return (
    <motion.div
      data-line={line.key}
      role="group"
      aria-label={`ردیف ${toPersianDigits(index)}: ${product.name}`}
      onKeyDown={onKey}
      initial={animate ? { opacity: 0, y: 6 } : false}
      animate={{ opacity: 1, y: 0 }}
      className={`group flex flex-wrap sm:flex-nowrap items-center gap-x-3 gap-y-1.5 px-3 min-h-[46px] py-1 rounded-xl ${plain ? '-mx-3' : ''} hover:bg-[var(--bg-surface-muted)] focus-within:bg-[var(--bg-surface-muted)] transition-colors`}
    >
      <span aria-hidden className="w-6 shrink-0 text-center text-[12px] text-[var(--text-tertiary)] tabular-nums">
        {toPersianDigits(index)}
      </span>
      <div className="min-w-0 flex-1 basis-[60%] sm:basis-0">
        <div className="truncate text-[14px] font-semibold leading-5">{product.name}</div>
        {(places || earned) && (
          <div className="flex items-center gap-1.5 text-[12px] leading-4 text-[var(--text-secondary)]">
            {places && (
              <span className="flex min-w-0 items-center gap-1.5" style={short || places.level === 'out' ? { color: LEVEL_COLOR.out } : undefined}>
                <span aria-hidden className="size-1.5 rounded-full shrink-0" style={{ backgroundColor: LEVEL_COLOR[short ? 'out' : places.level] }} />
                <span className="truncate">{stockWords(places, product.unit, qty ?? 0)}</span>
              </span>
            )}
            {places && earned && <span aria-hidden className="text-[var(--text-tertiary)]">·</span>}
            {earned && (
              <span className="shrink-0 tabular-nums" style={{ color: earned.belowCost ? LEVEL_COLOR.out : 'var(--text-tertiary)' }}>
                {costWords(earned)}
              </span>
            )}
          </div>
        )}
      </div>
      <button type="button" onClick={onRemove} aria-label={`حذف ${product.name}`} className="sm:order-last grid place-items-center size-8 shrink-0 rounded-full text-[var(--text-tertiary)] sm:opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-[var(--status-danger)] cursor-pointer">
        <X aria-hidden className="size-4" />
      </button>
      <span aria-hidden className="basis-full h-0 sm:hidden" />
      <div data-qty className="flex items-center w-[104px] sm:w-[116px] shrink-0 rounded-full bg-[var(--bg-surface-muted)] group-hover:bg-[var(--bg-surface-solid)] group-focus-within:bg-[var(--bg-surface-solid)]">
        <button type="button" onClick={() => step(-1)} disabled={(qty ?? 0) <= 1} aria-label={`یکی کمتر: ${product.name}`} className="grid place-items-center size-9 shrink-0 rounded-full text-[var(--text-secondary)] disabled:opacity-30 cursor-pointer">
          <Minus aria-hidden className="size-3.5" />
        </button>
        <QuantityInput ariaLabel={`تعداد ${product.name}`} unit={product.unit} min={1} value={qty} onChange={onQty} className={`${BARE} text-center text-[14px] font-bold`} />
        <button type="button" onClick={() => step(1)} aria-label={`یکی بیشتر: ${product.name}`} className="grid place-items-center size-9 shrink-0 rounded-full text-[var(--text-secondary)] cursor-pointer">
          <Plus aria-hidden className="size-3.5" />
        </button>
      </div>
      <div className="min-w-0 flex-1 sm:w-28 sm:flex-none">
        <MoneyInput ariaLabel={`فی ${product.name}`} valueRial={line.unitPriceRial} onChange={onPrice} placeholder="فی" className={`${BARE} text-end text-[14px]`} />
        {line.source !== usualSource && (
          <div className="text-end text-[12px] leading-3" style={{ color: line.source === 'none' ? LEVEL_COLOR.low : 'var(--text-tertiary)' }}>
            {SOURCE_FA[line.source]}
          </div>
        )}
      </div>
      <div className="min-w-20 sm:w-28 shrink-0 text-end text-[14px] font-bold tabular-nums">{line.unitPriceRial === null || qty === null ? '—' : money(qty * line.unitPriceRial)}</div>
    </motion.div>
  );
}

/** Two letters, a code or a barcode; the answers say what there is and what it costs this customer. */
function GoodsSearch({
  products, big, inputRef, describe, onPick,
}: {
  products: Product[];
  big: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  describe: (product: Product) => { places: StockPlaces | null; price: number | null; costRial: number | null };
  /** `scanned`: the whole code was typed, as a barcode reader does; the next one may follow at once. */
  onPick: (product: Product, scanned: boolean) => void;
}) {
  const [typed, setTyped] = useState('');
  const [at, setAt] = useState(0);
  const listId = useId();
  const index = useMemo(() => goodsIndex(products), [products]);
  const found = useMemo(() => searchGoods(index, typed), [index, typed]);
  const open = typed.trim().length > 0;
  const pick = (product: Product) => {
    const code = normalizePersianText(typed);
    onPick(product, [product.sku, product.barcode].some((c) => c && normalizePersianText(String(c)) === code));
    setTyped('');
    setAt(0);
  };
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setAt((was) => Math.max(0, Math.min(found.length - 1, was + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter' && found[at]) {
      event.preventDefault();
      pick(found[at]);
    } else if (event.key === 'Escape' && typed) {
      event.stopPropagation();
      setTyped('');
    }
  };
  return (
    <div className="relative">
      <div
        className={`flex items-center gap-2.5 ${
          big ? 'h-12 px-4 rounded-2xl bg-[var(--bg-surface-solid)] shadow-[var(--shadow-resting)]' : 'h-11 px-3 rounded-xl bg-[var(--bg-surface-muted)]'
        } focus-within:ring-2 focus-within:ring-[var(--brand-primary)]`}
      >
        <Search aria-hidden className="size-[18px] shrink-0 text-[var(--text-secondary)]" />
        <input
          ref={inputRef}
          role="combobox"
          aria-label="جست‌وجوی کالا"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && found[at] ? `${listId}-${at}` : undefined}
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
                    <div className="truncate text-[12px] text-[var(--text-secondary)]">{[product.category, product.sku && toPersianDigits(product.sku)].filter(Boolean).join(' · ')}</div>
                  </div>
                  {places && (
                    <span className="shrink-0 inline-flex items-center gap-1.5 text-[12px]" style={{ color: places.level === 'ok' ? 'var(--text-secondary)' : LEVEL_COLOR[places.level] }}>
                      <span aria-hidden className="size-1.5 rounded-full" style={{ backgroundColor: LEVEL_COLOR[places.level] }} />
                      {stockWords(places, product.unit)}
                    </span>
                  )}
                  <span className="min-w-24 shrink-0 whitespace-nowrap text-end tabular-nums">
                    <span className="block text-[13px] font-bold">{price === null ? '—' : money(price)}</span>
                    {costRial !== null && <span className="block text-[12px] leading-4 text-[var(--text-tertiary)]">{`خرید ${money(costRial)}`}</span>}
                  </span>
                </div>
              );
            })}
          </div>
          {found.length === 0 && <p role="status" className="px-3 py-4 text-[13px] text-[var(--text-secondary)]">{`کالایی با «${typed.trim()}» پیدا نشد.`}</p>}
        </div>
      )}
    </div>
  );
}

function PartySearch({ parties, balances, onPick }: { parties: Party[]; balances?: PartyBalanceSummary[]; onPick: (id: string) => void }) {
  const [typed, setTyped] = useState('');
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const listId = useId();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const index = useMemo(
    () => parties.filter((p) => p.type !== 'supplier').map((party) => ({ party, text: normalizePersianText(`${party.name} ${party.phone ?? ''}`) })),
    [parties]
  );
  const found = useMemo(() => {
    const words = normalizePersianText(typed).split(' ').filter(Boolean);
    return index.filter((entry) => words.every((w) => entry.text.includes(w))).slice(0, 7).map((entry) => entry.party);
  }, [index, typed]);
  const owed = (id: string) => balances?.find((b) => b.partyId === id)?.netReceivableRial ?? 0;
  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      setOpen(true);
      setAt((was) => Math.max(0, Math.min(found.length - 1, was + (event.key === 'ArrowDown' ? 1 : -1))));
    } else if (event.key === 'Enter' && open && found[at]) {
      event.preventDefault();
      onPick(found[at].id);
    } else if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
    }
  };
  return (
    <div className="relative">
      <div className="flex items-center gap-2.5 h-11 px-3 rounded-xl bg-[var(--bg-surface-muted)] focus-within:ring-2 focus-within:ring-[var(--brand-primary)]">
        <UserRound aria-hidden className="size-[18px] shrink-0 text-[var(--text-secondary)]" />
        <input
          ref={input}
          role="combobox"
          aria-label="مشتری"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={open && found[at] ? `${listId}-${at}` : undefined}
          placeholder="مشتری: نام یا شماره"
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
          <div id={listId} role="listbox" aria-label="مشتریان">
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
                {owed(party.id) > 0 && <span className="shrink-0 text-[12px] text-[var(--text-secondary)] tabular-nums">{`بدهی ${money(owed(party.id))}`}</span>}
                <span className="shrink-0 text-[12px] text-[var(--text-tertiary)] tabular-nums">{party.phone ? toPersianDigits(party.phone) : ''}</span>
              </div>
            ))}
          </div>
          {found.length === 0 && <p role="status" className="px-3 py-3 text-[13px] text-[var(--text-secondary)]">{`مشتری‌ای با «${typed.trim()}» پیدا نشد.`}</p>}
        </div>
      )}
    </div>
  );
}

/** The sheet as it will be printed, for reading only. */
function Sheet({
  businessName, party, lines, subtotalRial, discountRial, payableRial, dateLabel,
}: {
  businessName: string;
  party?: Party;
  lines: Line[];
  subtotalRial: number;
  discountRial: number;
  payableRial: number;
  dateLabel: string;
}) {
  return (
    <div className="rounded-2xl bg-[var(--bg-surface-solid)] p-6 text-[13px] leading-6">
      <div className="flex items-start justify-between">
        <div className="text-[18px] font-extrabold">{businessName}</div>
        <div className="text-end text-[12px] text-[var(--text-secondary)]">
          فاکتور فروش
          <br />
          {dateLabel}
        </div>
      </div>
      <div className="mt-4 text-[12px] text-[var(--text-secondary)]">خریدار</div>
      <div className="font-bold">{party?.name ?? '—'}</div>
      <div className="mt-4 space-y-1">
        {lines.map((l, i) => (
          <div key={l.key} className="flex items-baseline gap-2 tabular-nums">
            <span className="w-5 text-[var(--text-tertiary)]">{toPersianDigits(i + 1)}</span>
            <span className="min-w-0 flex-1 truncate">{l.product.name}</span>
            <span className="text-[var(--text-secondary)]">{l.qty === null ? '—' : `${num(l.qty)} ${l.product.unit}`}</span>
            <span className="w-24 text-end font-semibold">{l.qty === null || l.unitPriceRial === null ? '—' : money(l.qty * l.unitPriceRial)}</span>
          </div>
        ))}
        {lines.length === 0 && <div className="py-6 text-center text-[var(--text-tertiary)]">هنوز کالایی نیست</div>}
      </div>
      <div className="mt-4 space-y-1 border-t border-[var(--border-hairline)] pt-3 tabular-nums">
        <div className="flex justify-between text-[var(--text-secondary)]">
          <span>جمع</span>
          <span>{money(subtotalRial)}</span>
        </div>
        {discountRial > 0 && (
          <div className="flex justify-between text-[var(--text-secondary)]">
            <span>تخفیف</span>
            <span>{money(discountRial)}</span>
          </div>
        )}
        <div className="flex justify-between text-[16px] font-extrabold">
          <span>قابل پرداخت</span>
          <span>{`${money(payableRial)} تومان`}</span>
        </div>
      </div>
    </div>
  );
}
