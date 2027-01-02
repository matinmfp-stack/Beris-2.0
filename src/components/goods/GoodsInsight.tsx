import { useMemo, useState, type ReactNode } from 'react';
import { jalaliDateLabel } from '../../engine/jalali.ts';
import { goodsInsight, lookAlikeInvoices, priceMoves } from '../../lib/goodsInsight.ts';
import { percentFa } from '../../lib/productDraft.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { count, money } from './productFacts.tsx';

const STEP = 10;

const KIND_WORDS: Record<string, string> = { sale: 'فروش', purchase: 'خرید', sale_return: 'برگشت از فروش', purchase_return: 'برگشت از خرید' };

/** A card of the page: a name, one sentence that says the point, and the rows under it, ten at a time. */
function Card<T>({ name, says, rows, rowOf, more }: { name: string; says?: string; rows: T[]; rowOf: (row: T) => ReactNode; more: string }) {
  const [shown, setShown] = useState(STEP);
  const rest = rows.length - shown;
  return (
    <section role="region" aria-label={name} className="soft-card space-y-2 p-4">
      <h2 className="text-[15px] font-bold">{name}</h2>
      {says && <p className="text-[13px] leading-6 text-[var(--text-secondary)] tabular-nums">{says}</p>}
      <div className="divide-y divide-[var(--border-hairline)]">{rows.slice(0, shown).map(rowOf)}</div>
      {rest > 0 && (
        <div className="flex justify-center pt-1">
          <button type="button" onClick={() => setShown((n) => n + STEP)} className="min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-5 text-[13px] font-medium">
            {`${count(Math.min(STEP, rest))} ${more}`}
          </button>
        </div>
      )}
    </section>
  );
}

/** A share of the sales in words. Something that sold is never "zero percent". */
const shareWords = (share: number) => (share > 0 ? percentFa(share) : 'کمتر از ۰٫۱٪');

// On a phone a row is two lines, the name whole and what is said of it under it; on a wide screen they sit side by side.
const ROW = 'flex flex-col gap-0.5 py-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3';
const NAME = 'min-w-0 text-[14px] font-semibold sm:truncate';
const FACT = 'text-[13px] tabular-nums text-[var(--text-secondary)] sm:shrink-0';

/**
 * What the invoices say about the goods: the few that make the sales, those that sell little, what sits unsold,
 * where the purchase price moved and which invoices look like one entered twice. A card with nothing to say is not drawn.
 */
export function GoodsInsightView({ workspace }: { workspace: WorkspaceSnapshot }) {
  const seesCost = workspace.authContext?.scopes.costPriceAllowed === true;
  const seen = useMemo(() => goodsInsight(workspace.products, workspace.invoices), [workspace.products, workspace.invoices]);
  const moves = useMemo(() => (seesCost ? priceMoves(workspace.invoices, workspace.products) : []), [seesCost, workspace.invoices, workspace.products]);
  const alike = useMemo(() => lookAlikeInvoices(workspace.invoices), [workspace.invoices]);
  const brings = (n: number) => (n === 1 ? 'می‌آورد' : 'می‌آورند');
  const has = (n: number) => (n === 1 ? 'دارد' : 'دارند');
  const tailValue = seen.tail.rows.reduce((sum, row) => sum + row.stockValueRial, 0);
  const nothing = seen.makers.rows.length + seen.tail.rows.length + seen.asleep.rows.length + moves.length + alike.length === 0;

  return (
    <div className="space-y-4">
      {!seen.hasSales && (
        <p className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-3 text-[13px] leading-6 text-[var(--text-secondary)]">
          هنوز فروشی ثبت نشده است. پس از چند فاکتور فروش، اینجا می‌گوید کدام کالاها فروش را می‌سازند و کدام‌ها در انبار مانده‌اند.
        </p>
      )}
      {seen.hasSales && nothing && <p className="rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-3 text-[13px] leading-6 text-[var(--text-secondary)]">چیزی برای گفتن نیست.</p>}

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {seen.makers.rows.length > 0 && (
          <Card
            name="کالاهایی که فروش را می‌سازند"
            says={`${count(seen.makers.rows.length)} کالا از ${count(seen.goods)} کالا، ${percentFa(seen.makers.share)} فروش را ${brings(seen.makers.rows.length)}.`}
            rows={seen.makers.rows}
            more="کالای دیگر"
            rowOf={(row) => (
              <div key={row.id} data-insight-row className={ROW}>
                <span className={NAME}>{row.name}</span>
                <span className="text-[13px] font-bold tabular-nums sm:shrink-0">{`${shareWords(row.share)} فروش`}</span>
              </div>
            )}
          />
        )}

        {seen.asleep.rows.length > 0 && (
          <Card
            name="در انبار مانده و فروش نرفته"
            says={`${count(seen.asleep.rows.length)} کالا موجودی ${has(seen.asleep.rows.length)} ولی در فاکتورهای ثبت‌شده هیچ فروشی ${seen.asleep.rows.length === 1 ? 'ندارد' : 'ندارند'}.${seesCost && seen.asleep.stockValueRial > 0 ? ` ارزش این موجودی ${money(seen.asleep.stockValueRial)} تومان است.` : ''}`}
            rows={seen.asleep.rows}
            more="کالای دیگر"
            rowOf={(row) => (
              <div key={row.id} data-insight-row className={ROW}>
                <span className={NAME}>{row.name}</span>
                <span className={FACT}>{`${count(row.qty)} ${row.unit}${seesCost && row.stockValueRial > 0 ? `، ${money(row.stockValueRial)} تومان` : ''}`}</span>
              </div>
            )}
          />
        )}

        {seen.tail.rows.length > 0 && (
          <Card
            name="کم‌فروش‌ها"
            says={`${count(seen.tail.rows.length)} کالا روی هم ${shareWords(seen.tail.share)} فروش را ${brings(seen.tail.rows.length)}${seesCost && tailValue > 0 ? ` و ${money(tailValue)} تومان موجودی ${has(seen.tail.rows.length)}` : ''}.`}
            rows={seen.tail.rows}
            more="کالای دیگر"
            rowOf={(row) => (
              <div key={row.id} data-insight-row className={ROW}>
                <span className={NAME}>{row.name}</span>
                <span className={FACT}>{`${shareWords(row.share)} فروش${seesCost && row.stockValueRial > 0 ? `، موجودی ${money(row.stockValueRial)} تومان` : ''}`}</span>
              </div>
            )}
          />
        )}

        {moves.length > 0 && (
          <Card
            name="قیمت خرید عوض شده"
            says="آخرین خرید هر کالا با خرید پیش از آن مقایسه شده است."
            rows={moves}
            more="کالای دیگر"
            rowOf={(move) => (
              <div key={move.id} data-insight-row className={ROW}>
                <div className="min-w-0">
                  <div className="text-[14px] font-semibold sm:truncate">{move.name}</div>
                  <div className="text-[12px] leading-5 text-[var(--text-secondary)] sm:truncate">{`${move.supplier}، ${jalaliDateLabel(move.dateIso)}`}</div>
                </div>
                <div className="flex flex-wrap items-baseline gap-x-2 sm:block sm:shrink-0 sm:text-end">
                  <div className="text-[13px] tabular-nums">{`از ${money(move.fromRial)} به ${money(move.toRial)} تومان`}</div>
                  <div className={`text-[13px] font-bold tabular-nums ${move.percent > 0 ? 'text-[var(--status-danger)]' : 'text-[var(--status-success)]'}`}>
                    {`${percentFa(Math.abs(move.percent))} ${move.percent > 0 ? 'گران‌تر' : 'ارزان‌تر'}`}
                  </div>
                </div>
              </div>
            )}
          />
        )}

        {alike.length > 0 && (
          <Card
            name="فاکتورهایی که شبیه هم‌اند"
            says="همان طرف، همان روز و همان مبلغ: شاید یکی دو بار ثبت شده باشد."
            rows={alike}
            more="فاکتور دیگر"
            rowOf={(pair) => (
              <div key={pair.id} data-insight-row className={ROW}>
                <span className="text-[14px] font-semibold sm:shrink-0">{`${pair.number} و ${pair.like}`}</span>
                <span className="min-w-0 text-[13px] text-[var(--text-secondary)] tabular-nums sm:truncate">{`${KIND_WORDS[pair.kind] ?? 'فاکتور'}، ${pair.party}، ${money(pair.amountRial)} تومان، ${jalaliDateLabel(pair.dateIso)}`}</span>
              </div>
            )}
          />
        )}
      </div>
    </div>
  );
}
