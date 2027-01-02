import { formatToman } from './money.ts';
import type { InvoiceRecord, Party } from './types.ts';

/** What a sale on credit does to its customer's credit limit. All figures are integer rial. */
export interface SaleCredit {
  /** The limit in the customer's file; 0 means that nobody has set one. */
  limitRial: number;
  /** What the customer owes now; negative when the business owes them. Null when this person may not see it. */
  owedNowRial: number | null;
  /** The part of this sale that is not paid. */
  addsRial: number;
  /** How far the debt would be above the limit; 0 when it is not, when no limit is set, or when it is not known. */
  overByRial: number;
}

/**
 * Null when the sale leaves no debt. A cheque counts as paid here, as it does in the customer's balance.
 */
export function saleCredit(
  invoice: Pick<InvoiceRecord, 'type' | 'remainingCreditRial'>,
  party: Pick<Party, 'creditLimitRial'>,
  owedNowRial: number | null
): SaleCredit | null {
  const addsRial = invoice.remainingCreditRial;
  if (invoice.type !== 'sale' || !(addsRial > 0)) return null;
  return creditStanding(party, owedNowRial, addsRial);
}

/** Where a customer stands against their limit once `addsRial` more is owed; also before anything is added. */
export function creditStanding(party: Pick<Party, 'creditLimitRial'>, owedNowRial: number | null, addsRial: number): SaleCredit {
  const limitRial = Number(party.creditLimitRial) || 0;
  const overByRial = limitRial > 0 && owedNowRial !== null ? Math.max(0, owedNowRial + addsRial - limitRial) : 0;
  return { limitRial, owedNowRial, addsRial, overByRial };
}

/** The question asked before such a sale is posted. */
export function overCreditFa(credit: SaleCredit, partyName: string): string {
  return `با این فاکتور بدهی «${partyName}» به ${formatToman((credit.owedNowRial ?? 0) + credit.addsRial)} می‌رسد؛ ${formatToman(
    credit.overByRial
  )} بالاتر از سقف نسیهٔ او (${formatToman(credit.limitRial)}).`;
}
