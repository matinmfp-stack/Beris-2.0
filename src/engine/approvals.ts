import type { InvoiceRecord } from './types.ts';

/**
 * A draft invoice somebody still has to approve. Quotations and orders are converted, not approved, and a
 * returned draft is with its maker until it is sent again.
 */
export function awaitsApproval(inv: Pick<InvoiceRecord, 'status' | 'docKind' | 'approval'>): boolean {
  return (
    inv.status === 'draft' &&
    (!inv.docKind || inv.docKind === 'invoice') &&
    (!inv.approval || inv.approval.status === 'requested')
  );
}

/** Returned or rejected: waits for its maker to send it again or drop it. */
export function wasSentBack(inv: Pick<InvoiceRecord, 'status' | 'approval'>): boolean {
  return inv.status === 'rejected' || (inv.status === 'draft' && inv.approval?.status === 'returned');
}

/** Rows of a sale or a purchase that would be posted for nothing: every one, when discounts leave no amount at all. */
export function freeOfChargeLines(inv: Pick<InvoiceRecord, 'type' | 'lines' | 'grandTotalRial'>): string[] {
  if (inv.type !== 'sale' && inv.type !== 'purchase') return [];
  const rows = inv.grandTotalRial > 0 ? inv.lines.filter((l) => l.unitPriceRial === 0) : inv.lines;
  return rows.map((l) => l.description);
}

/** What the document itself is called wherever its state is shown. */
export function invoiceStatusLabelFa(inv: Pick<InvoiceRecord, 'status' | 'approval'>): string {
  if (inv.status === 'draft') return wasSentBack(inv) ? 'برگشت برای اصلاح' : 'پیش‌نویس';
  return { confirmed: 'ثبت قطعی', converted: 'تبدیل‌شده به فاکتور', reversed: 'برگردان‌شده', rejected: 'ردشده' }[inv.status];
}
