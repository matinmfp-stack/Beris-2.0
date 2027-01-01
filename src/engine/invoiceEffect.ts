import { toPersianDigits } from './persian.ts';
import type { InvoiceLineInput, InvoiceRecord, InvoiceType } from './types.ts';

/** What posting a document does to cash and bank, and to stock, in integer rial. */
export interface InvoiceEffect {
  /** Only the part that is paid in cash or through the bank. Credit and cheques move no money yet. */
  cashDeltaRial: number;
  /** Null when this person does not have the books to work it out from. */
  cashAfterRial: number | null;
  stockFa: string;
}

export function invoiceEffect(
  invoice: Pick<InvoiceRecord, 'type' | 'paidCashRial' | 'paidBankRial' | 'inventoryReceiptManaged' | 'inventoryReturnManaged' | 'salesOrderId'> & {
    lines: ReadonlyArray<Pick<InvoiceLineInput, 'qty' | 'productKind'>>;
  },
  liquidNowRial: number | null
): InvoiceEffect {
  const moneyIn = invoice.type === 'sale' || invoice.type === 'purchase_return';
  const paidRial = invoice.paidCashRial + invoice.paidBankRial;
  const cashDeltaRial = paidRial === 0 ? 0 : moneyIn ? paidRial : -paidRial;
  const units = invoice.lines.reduce((sum, line) => sum + (line.productKind === 'service' ? 0 : line.qty), 0);
  const stockFa =
    units === 0
      ? 'بدون تغییر موجودی'
      : invoice.inventoryReceiptManaged
        ? 'موجودی با رسید انبار بالا رفته است؛ این سند آن را تغییر نمی‌دهد'
        : invoice.inventoryReturnManaged
          ? 'موجودی با برگشت انبار بالا رفته است؛ این سند آن را تغییر نمی‌دهد'
          : invoice.salesOrderId
            ? 'کالا با حوالهٔ سفارش از انبار رفته است؛ این سند موجودی را تغییر نمی‌دهد'
            : `${moneyIn ? 'کاهش' : 'افزایش'} ${toPersianDigits(units)} واحد در انبار`;
  return { cashDeltaRial, cashAfterRial: liquidNowRial === null ? null : liquidNowRial + cashDeltaRial, stockFa };
}

export const INVOICE_TYPE_FA: Record<InvoiceType, string> = {
  sale: 'فاکتور فروش',
  purchase: 'فاکتور خرید',
  sale_return: 'برگشت از فروش',
  purchase_return: 'برگشت از خرید',
};
