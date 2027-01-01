import { useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { formatToman, rialToToman, tomanToRial } from '../../engine/money.ts';
import { parsePersianInteger, toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { WorkApprovalItem } from '../../types/workCenter.ts';

type Difference = NonNullable<WorkApprovalItem['purchaseDifference']>;

/** A bill that does not agree with its order or receipt: what differs, and a place to correct a misread number. */
export function PurchaseDifference({
  difference,
  busy,
  onCorrect,
}: {
  difference: Difference;
  busy: boolean;
  onCorrect: (lines: Array<{ qty: number; unitPriceRial: number }>) => Promise<void>;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState<Array<{ qty: string; price: string }> | null>(null);
  const shown = difference.lines.map((l) => ({ qty: toPersianDigits(l.qty), price: toPersianDigits(rialToToman(l.unitPriceRial)) }));
  // A price nobody touched is sent as it is on the bill, to the rial.
  const typed = (rows ?? []).map((r, i) => {
    const toman = parsePersianInteger(r.price);
    return {
      qty: parsePersianInteger(r.qty) ?? 0,
      unitPriceRial: r.price === shown[i].price ? difference.lines[i].unitPriceRial : toman === null ? -1 : tomanToRial(toman),
    };
  });
  const complete = typed.every((r) => r.qty > 0 && r.unitPriceRial >= 0);
  const total = complete ? typed.reduce((sum, r) => sum + r.qty * r.unitPriceRial, 0) : null;
  const field = 'w-full min-h-[40px] rounded-lg bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-3 text-xs tabular-nums';

  return (
    <section
      aria-label={t('اختلاف فاکتور با سفارش یا رسید', 'The bill differs from its order or receipt')}
      className="space-y-2.5 p-3.5 rounded-2xl border border-[var(--status-warning)]/60"
    >
      <p className="flex items-start gap-2 font-semibold text-[var(--text-primary)]">
        <AlertTriangle className="w-4 h-4 shrink-0 text-[var(--status-warning)]" aria-hidden="true" />
        {t('این فاکتور با سفارش یا رسید یکی نیست', 'This bill does not agree with its order or receipt')}
      </p>
      <ul className="list-disc ps-5 space-y-1 leading-relaxed text-[var(--text-primary)]">
        {difference.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      <p className="leading-relaxed text-[var(--text-secondary)]">
        {difference.acceptable
          ? t(
              'اگر عدد اشتباه خوانده شده است، آن را اصلاح کنید. اگر فاکتور درست است، اختلاف را با نوشتن دلیل بپذیرید؛ بدهی به مبلغ فاکتور ثبت می‌شود و بهای کالا در انبار همان بهای رسید می‌ماند.',
              'If a number was misread, correct it. If the bill is right, accept the difference with a reason: the debt is posted at the amount of the bill and the goods keep the cost on the receipt.'
            )
          : t(
              'فاکتورِ کالایی که نرسیده پذیرفته نمی‌شود. تعداد را اصلاح کنید یا فاکتور را رد کنید.',
              'A bill for goods that did not arrive is not accepted. Correct the quantity or reject the bill.'
            )}
      </p>
      {rows === null ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => setRows(shown)}
          className="min-h-[40px] px-3.5 rounded-lg border border-[var(--border-hairline)] font-medium cursor-pointer disabled:opacity-50"
        >
          {t('اصلاح تعداد یا قیمت', 'Correct quantity or price')}
        </button>
      ) : (
        <div className="space-y-3">
          {difference.lines.map((line, i) => {
            const change = (key: 'qty' | 'price', value: string) =>
              setRows(rows.map((r, at) => (at === i ? { ...r, [key]: value } : r)));
            return (
              <div key={i} className="space-y-1.5">
                <div className="font-medium text-[var(--text-primary)]">{line.label}</div>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[12px] text-[var(--text-secondary)]">{t('تعداد', 'Quantity')}</span>
                    <input inputMode="numeric" value={rows[i].qty} onChange={(e) => change('qty', e.target.value)} className={field} />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[12px] text-[var(--text-secondary)]">{t('قیمت واحد (تومان)', 'Unit price (toman)')}</span>
                    <input inputMode="numeric" value={rows[i].price} onChange={(e) => change('price', e.target.value)} className={field} />
                  </label>
                </div>
              </div>
            );
          })}
          <p className="text-[var(--text-secondary)]" aria-live="polite">
            {total === null
              ? t('تعداد و قیمت هر ردیف را به عدد وارد کنید.', 'Enter the quantity and price of every row as numbers.')
              : `${t('جمع ردیف‌ها:', 'Rows total:')} ${formatToman(total)}`}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !complete}
              onClick={() => void onCorrect(typed)}
              className="min-h-[40px] px-4 rounded-lg bg-[var(--brand-primary)] text-white font-semibold cursor-pointer disabled:opacity-45"
            >
              {t('ذخیره و مقایسهٔ دوباره', 'Save and compare again')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setRows(null)}
              className="min-h-[40px] px-3.5 rounded-lg border border-[var(--border-hairline)] font-medium cursor-pointer disabled:opacity-50"
            >
              {t('انصراف', 'Cancel')}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
