import type { InvoiceType } from '../../engine/types.ts';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';

/** What the sheet of each kind of document is called, who it is made out to, and what its last line says. */
export const SHEET_WORDS: Record<InvoiceType, { title: string; who: string; total: string }> = {
  sale: { title: 'فاکتور فروش', who: 'خریدار', total: 'قابل پرداخت' },
  purchase: { title: 'فاکتور خرید', who: 'فروشنده', total: 'قابل پرداخت' },
  sale_return: { title: 'برگشت از فروش', who: 'برگشت‌دهنده', total: 'مبلغ برگشت' },
  purchase_return: { title: 'برگشت از خرید', who: 'تأمین‌کننده', total: 'مبلغ برگشت' },
};

export interface SheetLine {
  key: string;
  name: string;
  /** «۳ کارتن», or a dash while it is not written. */
  qty: string;
  /** In toman, without the unit. */
  amount: string;
}

/** The sheet as it will be printed, for reading only: while an invoice is written, and beside the list of invoices. */
export function Sheet({
  title, who, total, businessName, partyName, lines, subtotalRial, discountRial, taxRial = 0, payableRial, dateLabel,
}: {
  title: string;
  who: string;
  total: string;
  businessName: string;
  partyName?: string;
  lines: SheetLine[];
  subtotalRial: number;
  discountRial: number;
  /** Left out while an invoice is written: the server works it out when it posts. */
  taxRial?: number;
  payableRial: number;
  dateLabel: string;
}) {
  const money = (rial: number) => formatToman(rial, { withUnit: false });
  return (
    <div className="rounded-2xl bg-[var(--bg-surface-solid)] p-6 text-[13px] leading-6">
      <div className="flex items-start justify-between">
        <div className="text-[18px] font-extrabold">{businessName}</div>
        <div className="text-end text-[12px] text-[var(--text-secondary)]">
          {title}
          <br />
          {dateLabel}
        </div>
      </div>
      <div className="mt-4 text-[12px] text-[var(--text-secondary)]">{who}</div>
      <div className="font-bold">{partyName ?? '—'}</div>
      <div className="mt-4 space-y-1">
        {lines.map((l, i) => (
          <div key={l.key} className="flex items-baseline gap-2 py-0.5 tabular-nums">
            <span className="w-5 text-[var(--text-tertiary)]">{toPersianDigits(i + 1)}</span>
            <span className="min-w-0 flex-1 break-words leading-5">{l.name}</span>
            <span className="shrink-0 text-[var(--text-secondary)]">{l.qty}</span>
            <span className="w-24 shrink-0 text-end font-semibold">{l.amount}</span>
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
        {taxRial > 0 && (
          <div className="flex justify-between text-[var(--text-secondary)]">
            <span>مالیات بر ارزش افزوده</span>
            <span>{money(taxRial)}</span>
          </div>
        )}
        <div className="flex justify-between text-[16px] font-extrabold">
          <span>{total}</span>
          <span>{`${money(payableRial)} تومان`}</span>
        </div>
      </div>
    </div>
  );
}
