import { createContext, useContext, useMemo } from 'react';
import type { SaleCredit } from '../../engine/saleCredit.ts';
import type { InvoiceRecord } from '../../engine/types.ts';
import { useI18n } from '../../i18n/index.tsx';
import { ConflictHttpError } from '../../lib/apiClient.ts';

/** A sale that is being written, or the id of one that is saved. */
export type CreditSale = { invoiceId: string } | Pick<InvoiceRecord, 'type' | 'partyId' | 'remainingCreditRial'>;

/** What the open workspace knows about customers' credit, and the one question that is asked about it. */
export interface SaleCreditSource {
  /** Null when the sale leaves no debt, or is not known here. */
  creditOf: (sale: CreditSale) => SaleCredit | null;
  /** What a customer owes now, as this person is shown it. Null when it is not known here. */
  owedBy?: (partyId: string) => number | null;
  /** True when the person wants the sale posted although it goes above the limit. */
  ask: (messageFa: string) => Promise<boolean>;
}

export const SaleCreditContext = createContext<SaleCreditSource | null>(null);

/**
 * Posts once. If the server answers that the sale goes above the customer's limit, the person is asked, and it is
 * sent again only on a yes. `false` means that they went back and nothing was posted.
 */
export async function postWithCreditQuestion<T>(
  send: (extra: { acceptOverCredit?: true }) => Promise<T>,
  ask: SaleCreditSource['ask'] | undefined
): Promise<T | false> {
  try {
    return await send({});
  } catch (err) {
    if (!ask || !(err instanceof ConflictHttpError) || !err.payload?.overCredit) throw err;
    return (await ask(err.message)) ? send({ acceptOverCredit: true }) : false;
  }
}

/** What the customer owes, what this sale adds, and the limit: beside the button that posts it (WRK-06). */
export function SaleCreditLine({ sale }: { sale: CreditSale }) {
  const source = useContext(SaleCreditContext);
  const { t, formatMoney } = useI18n();
  const key = 'invoiceId' in sale ? sale.invoiceId : `${sale.type}|${sale.partyId}|${sale.remainingCreditRial}`;
  // The key holds everything `sale` says, so a new object with the same contents is not worked out again.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const credit = useMemo(() => source?.creditOf(sale) ?? null, [source, key]);
  if (!credit) return null;
  const { owedNowRial, addsRial, limitRial, overByRial } = credit;
  const cell = (label: string, value: string) => (
    <div>
      <div className="text-[var(--text-secondary)]">{label}</div>
      <div className="font-semibold mt-0.5">{value}</div>
    </div>
  );
  return (
    <div
      role="note"
      aria-label={t('اعتبار مشتری', 'Customer credit')}
      className={`rounded-2xl border p-3.5 space-y-2 text-xs tabular-nums ${
        overByRial > 0 ? 'border-[var(--status-danger)]/40 bg-[var(--status-danger)]/8' : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]'
      }`}
    >
      <div className="grid grid-cols-3 gap-2">
        {cell(
          owedNowRial !== null && owedNowRial < 0 ? t('طلب مشتری از ما', 'We owe them') : t('بدهی کنونی مشتری', 'Owes now'),
          owedNowRial === null ? t('برای نقش شما نمایش داده نمی‌شود', 'Not shown to your role') : formatMoney(Math.abs(owedNowRial))
        )}
        {cell(t('نسیهٔ این فاکتور', 'This invoice adds'), formatMoney(addsRial))}
        {cell(t('سقف نسیه', 'Credit limit'), limitRial > 0 ? formatMoney(limitRial) : t('سقف نسیه ثبت نشده', 'No limit set'))}
      </div>
      {overByRial > 0 && (
        <p className="font-semibold text-[var(--status-danger)] leading-relaxed">
          {t(`با این فاکتور، بدهی ${formatMoney(overByRial)} بالاتر از سقف می‌رود.`, `This invoice takes the debt ${formatMoney(overByRial)} above the limit.`)}
        </p>
      )}
    </div>
  );
}
