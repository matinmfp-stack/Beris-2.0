import { useId, useState } from 'react';
import { invoiceOpenBalanceRial } from '../engine/accounting.ts';
import { formatToman } from '../engine/money.ts';
import type { CheckRecord, InvoiceRecord, Product } from '../engine/types.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';

/** What the reversal will change, in the order a person asks about it. */
export function reversalEffectsFa(
  inv: InvoiceRecord,
  products: Array<Pick<Product, 'id' | 'kind'>> = [],
  checks: Array<Pick<CheckRecord, 'invoiceId' | 'status'>> = []
): string[] {
  const isSaleSide = inv.type === 'sale' || inv.type === 'purchase_return';
  const services = new Set(products.filter((p) => p.kind === 'service').map((p) => p.id));
  const hasGoods =
    !inv.inventoryReceiptManaged && !inv.inventoryReturnManaged && inv.lines.some((l) => l.productId && !services.has(l.productId));
  const paidNow = inv.paidCashRial + inv.paidBankRial;
  const settledLater = inv.remainingCreditRial - invoiceOpenBalanceRial(inv);
  return [
    `سند معکوس به مبلغ ${formatToman(inv.grandTotalRial)} با تاریخ امروز در دفتر ثبت می‌شود.`,
    hasGoods && (isSaleSide ? 'کالاهای این سند به موجودی انبار برمی‌گردد.' : 'کالاهای این سند از موجودی انبار کم می‌شود.'),
    inv.remainingCreditRial > 0 && `ماندهٔ ${formatToman(inv.remainingCreditRial)} از حساب ${inv.partyName} برداشته می‌شود.`,
    settledLater > 0 && `${formatToman(settledLater)} که بعداً برای آن پرداخت شده، در حساب ${inv.partyName} آزاد می‌ماند.`,
    paidNow > 0 &&
      (isSaleSide
        ? `${formatToman(paidNow)} پول نقد یا بانکیِ همین سند از صندوق یا بانک کم می‌شود؛ آن را باید به ${inv.partyName} پس بدهید.`
        : `${formatToman(paidNow)} پول نقد یا بانکیِ همین سند به صندوق یا بانک برمی‌گردد؛ آن را باید از ${inv.partyName} پس بگیرید.`),
    checks.some((c) => c.invoiceId === inv.id && c.status !== 'cancelled') && 'چک این سند باطل می‌شود.',
  ].filter((line): line is string => Boolean(line));
}

/**
 * Takes a posted invoice back: what will change, why, then the button. The document stays in the books with
 * the reason and the name of whoever did it.
 */
export function ReverseInvoice({
  invoice,
  products,
  checks,
  startOpen = false,
  onReverse,
}: {
  invoice: InvoiceRecord;
  products?: Array<Pick<Product, 'id' | 'kind'>>;
  checks?: Array<Pick<CheckRecord, 'invoiceId' | 'status'>>;
  startOpen?: boolean;
  onReverse: (invoiceId: string, reason: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(startOpen);
  const [reason, setReason] = useState('');
  const { run, isBusy } = useAsyncAction();
  const fieldId = useId();
  const busy = isBusy('reverse');
  const ready = reason.trim().length >= 3;

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="w-full min-h-[40px] rounded-full border border-[var(--status-danger)] text-[var(--status-danger)] text-xs font-medium cursor-pointer"
      >
        برگرداندن این فاکتور
      </button>
    );
  }

  return (
    <div role="group" aria-label={`برگرداندن ${invoice.number}`} className="p-3.5 rounded-2xl border border-[var(--status-danger)]/40 space-y-3 text-xs">
      <p className="font-semibold text-sm">{invoice.number} برگردانده شود؟</p>
      <ul className="list-disc ps-4 space-y-1.5 leading-relaxed text-[var(--text-secondary)]">
        {reversalEffectsFa(invoice, products, checks).map((effect) => (
          <li key={effect}>{effect}</li>
        ))}
      </ul>
      <div className="space-y-1">
        <label htmlFor={fieldId} className="font-medium">
          دلیل برگرداندن (الزامی)
        </label>
        <textarea
          id={fieldId}
          rows={2}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="مثلاً: قیمت اشتباه وارد شده بود"
          className="w-full rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-3 py-2 text-[var(--text-primary)]"
        />
        <p className="text-[var(--text-secondary)]">دلیل و نام شما در سابقهٔ این فاکتور می‌ماند.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={!ready || busy}
          onClick={() => void run('reverse', () => onReverse(invoice.id, reason.trim())).catch(() => undefined)}
          className="min-h-[40px] px-4 rounded-full bg-[var(--status-danger)] text-[var(--bg-surface)] font-semibold cursor-pointer disabled:opacity-50"
        >
          بله، برگردانده شود
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => setOpen(false)}
          className="min-h-[40px] px-4 rounded-full border border-[var(--border-hairline)] font-medium cursor-pointer disabled:opacity-50"
        >
          انصراف
        </button>
      </div>
    </div>
  );
}
