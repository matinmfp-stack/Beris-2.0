import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import { SALE_PRICE_NAMES, type PriceOffer, type SalePriceField } from '../../lib/priceAfterPurchase.ts';
import { marginOf, percentFa } from '../../lib/productDraft.ts';
import { MoneyInput } from '../forms/MoneyInput.tsx';
import { useFormDialog } from '../os/useFormDialog.tsx';

export type PriceChange = { productId: string } & Partial<Record<SalePriceField, number>>;

interface PriceReviewSheetProps {
  offers: PriceOffer[];
  /** Opened right after the purchase was posted, and only with the goods of that purchase. */
  afterPurchase?: boolean;
  /** `changes`: the prices as the person left them. `kept`: goods whose price they chose to leave. `false`: nothing was saved. */
  onSave: (changes: PriceChange[], kept: string[]) => Promise<void | false>;
  onClose: () => void;
}

const money = (rial: number) => formatToman(rial, { withUnit: false });
const oneDecimal = (percent: number) => percentFa(Math.round(percent * 10) / 10);

type Written = Record<string, { kept: boolean; prices: Partial<Record<SalePriceField, number | null>> }>;
const startOf = (offers: PriceOffer[]): Written =>
  Object.fromEntries(
    offers.map((offer) => [offer.productId, { kept: false, prices: Object.fromEntries(offer.prices.map((p) => [p.field, p.offeredRial ?? p.nowRial])) }])
  );

/**
 * The sale prices of goods that were bought for more than before. The price written in each field comes from one
 * fixed rule (the share the old price earned, kept over the new purchase price); nothing is changed until the person
 * confirms, and they may change any of it, keep a price as it is, or leave the whole question for later.
 */
export function PriceReviewSheet({ offers, afterPurchase = false, onSave, onClose }: PriceReviewSheetProps) {
  const panelRef = useRef<HTMLFormElement>(null);
  const [written, setWritten] = useState<Written>(() => startOf(offers));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({ open: true, panelRef, onClose, busy });

  const of = (offer: PriceOffer) => written[offer.productId] ?? startOf([offer])[offer.productId];
  const changing = offers.filter((offer) => !of(offer).kept);
  const keptCount = offers.length - changing.length;
  const n = (value: number) => toPersianDigits(value);

  const setKept = (offer: PriceOffer, kept: boolean) => {
    setProblem(null);
    setWritten((was) => ({ ...was, [offer.productId]: { ...startOf([offer])[offer.productId], kept } }));
  };
  const setPrice = (offer: PriceOffer, field: SalePriceField, rial: number | null) => {
    setProblem(null);
    setWritten((was) => ({ ...was, [offer.productId]: { kept: false, prices: { ...of(offer).prices, [field]: rial } } }));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const changes: PriceChange[] = [];
    for (const offer of changing) {
      const change: PriceChange = { productId: offer.productId };
      for (const price of offer.prices) {
        const rial = of(offer).prices[price.field];
        if (!rial || rial <= 0) {
          setProblem(`${SALE_PRICE_NAMES[price.field]} ${offer.name} را بنویسید، یا «همین قیمت بماند» را بزنید.`);
          return;
        }
        change[price.field] = rial;
      }
      changes.push(change);
    }
    setBusy(true);
    setProblem(null);
    try {
      const saved = await onSave(changes, offers.filter((offer) => of(offer).kept).map((offer) => offer.productId));
      if (saved !== false) onClose();
    } catch (err) {
      setProblem(err instanceof Error && err.message ? err.message : 'قیمت‌ها ثبت نشد. دوباره تلاش کنید.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <form
        ref={panelRef}
        {...dialogProps}
        aria-labelledby="price-review-title"
        onSubmit={save}
        style={{ boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="relative z-10 flex w-full max-w-xl flex-col frosted-surface border border-[var(--border-hairline)] sm:rounded-3xl rounded-t-3xl max-h-[90vh]"
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3">
          <div>
            <h2 id="price-review-title" className="text-lg font-bold">قیمت فروش پس از خرید گران‌تر</h2>
            <p className="mt-1 text-[13px] leading-6 text-[var(--text-secondary)]">
              {afterPurchase
                ? `${n(offers.length)} کالای این خرید گران‌تر از قبل تمام شد.`
                : `${n(offers.length)} کالا گران‌تر از قبل خریده شده و قیمت فروشش هنوز بازبینی نشده است.`}
              {' '}قیمتی که نوشته شده همان سهم سود قبلی را روی خرید تازه نگه می‌دارد؛ هر کدام را می‌توانید عوض کنید.
            </p>
          </div>
          <button type="button" onClick={requestClose} aria-label="بستن" className="grid size-11 shrink-0 place-items-center rounded-full text-[var(--text-secondary)] cursor-pointer hover:bg-[var(--bg-surface-muted)]">
            <X className="size-5" aria-hidden />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pb-4">
          {offers.map((offer) => {
            const mine = of(offer);
            return (
              <section key={offer.productId} role="group" aria-label={offer.name} className="rounded-2xl bg-[var(--bg-surface-muted)] p-4">
                <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between sm:gap-3">
                  <div className="min-w-0">
                    <h3 className="text-[15px] font-bold leading-6">{offer.name}</h3>
                    <p className="mt-0.5 text-[13px] leading-6 text-[var(--text-secondary)]">
                      {`قبلاً هر ${offer.unit} ${money(offer.costBeforeRial)} تمام می‌شد، این بار ${money(offer.boughtAtRial)} تومان (${oneDecimal(offer.risePercent)} گران‌تر).`}
                    </p>
                    <p className="text-[12px] leading-5 text-[var(--text-secondary)]">{`فاکتور خرید ${offer.invoiceNumber}`}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setKept(offer, !mine.kept)}
                    disabled={busy}
                    className="-ms-3 shrink-0 self-start min-h-11 sm:ms-0 sm:min-h-9 rounded-full px-3 text-[13px] font-medium text-[var(--brand-primary)] cursor-pointer hover:bg-[var(--bg-surface-solid)]"
                  >
                    {mine.kept ? 'قیمت پیشنهادی' : 'همین قیمت بماند'}
                  </button>
                </div>

                <div className="mt-3 space-y-2.5">
                  {offer.prices.map((price) => {
                    const rial = mine.kept ? price.nowRial : (mine.prices[price.field] ?? null);
                    const earns = rial ? marginOf(rial, offer.boughtAtRial) : null;
                    const under = rial !== null && rial > 0 && rial < offer.boughtAtRial;
                    const name = SALE_PRICE_NAMES[price.field];
                    return (
                      <div key={price.field}>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span className="w-28 shrink-0 text-[13px] font-medium">{name}</span>
                          <MoneyInput
                            valueRial={rial}
                            onChange={(next) => setPrice(offer, price.field, next)}
                            ariaLabel={`${name} ${offer.name}`}
                            disabled={mine.kept || busy}
                            className="h-11 w-36 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-solid)] px-3 text-[15px] font-bold tabular-nums disabled:opacity-60"
                          />
                          <span className="text-[13px] text-[var(--text-secondary)]">تومان</span>
                          <span className="text-[13px] text-[var(--text-secondary)]">{`اکنون ${money(price.nowRial)}`}</span>
                        </div>
                        <p className={`mt-1 ps-[7.75rem] text-[12px] leading-5 ${under ? 'text-[var(--status-danger)]' : 'text-[var(--text-secondary)]'}`}>
                          {under
                            ? 'کمتر از بهای خرید تازه است.'
                            : earns
                              ? `سود هر ${offer.unit} ${money(earns.perUnitRial)} تومان (${percentFa(earns.percent)})`
                              : ' '}
                          {!mine.kept && price.offeredRial === null && ' این قیمت از بهای خرید قبلی هم کمتر بود و پیشنهادی ندارد.'}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>

        <div className="shrink-0 border-t border-[var(--border-hairline)] px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          {problem && (
            <p role="alert" className="mb-2 text-[13px] leading-6 text-[var(--status-danger)]">
              {problem}
            </p>
          )}
          {keptCount > 0 && changing.length > 0 && (
            <p className="mb-2 text-[12px] leading-5 text-[var(--text-secondary)]">{`قیمت ${n(keptCount)} کالا همان می‌ماند.`}</p>
          )}
          <div className="flex items-center gap-2">
            <button type="submit" disabled={busy} className="flex-1 min-h-11 rounded-full bg-[var(--brand-primary)] text-[var(--text-on-brand)] text-[14px] font-bold cursor-pointer disabled:opacity-60">
              {changing.length > 0 ? `ثبت قیمت ${n(changing.length)} کالا` : 'قیمت‌ها همان بماند'}
            </button>
            <button type="button" onClick={requestClose} disabled={busy} className="px-5 min-h-11 rounded-full bg-[var(--bg-surface-muted)] text-[14px] cursor-pointer">
              بعداً
            </button>
          </div>
        </div>
      </form>
      {leaveQuestion}
    </div>
  );
}
