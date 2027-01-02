import { priceChangeWords, type PriceChange } from '../../engine/priceRule.ts';

/**
 * Said wherever an invoice is read: which rows were sold under the price list, by how much, and the reason its seller
 * wrote. Whoever approves the sale reads it here and does not compare prices by hand.
 */
export function PriceChangeNote({ change, className = '' }: { change: PriceChange; className?: string }) {
  return (
    <div role="note" aria-label="قیمت پایین‌تر از فهرست" className={`space-y-1 text-[13px] leading-6 ${className}`}>
      <div className="font-semibold">قیمت پایین‌تر از فهرست</div>
      <ul className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">
        {priceChangeWords(change).map((words) => (
          <li key={words}>{words}</li>
        ))}
      </ul>
      {change.reason && <p>{`دلیل${change.byName ? ` (${change.byName})` : ''}: ${change.reason}`}</p>}
    </div>
  );
}
