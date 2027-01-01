import { jalaliDateLabel } from '../../engine/jalali.ts';
import { formatToman } from '../../engine/money.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { WorkApprovalItem } from '../../types/workCenter.ts';
import { ListPager, usePagedList } from '../os/ListPager.tsx';

/** The invoice a person is asked to approve: what, how many, for how much (WRK-07). */
export function ApprovalDocument({ document }: { document: NonNullable<WorkApprovalItem['document']> }) {
  const { t, formatNum } = useI18n();
  const rows = usePagedList(document.lines, 8);
  const facts: Array<[string, string]> = [
    ...(document.lineDiscountRial > 0 ? [[t('تخفیف ردیف‌ها', 'Row discounts'), formatToman(document.lineDiscountRial)] as [string, string]] : []),
    ...(document.discountRial > 0 ? [[t('تخفیف فاکتور', 'Invoice discount'), formatToman(document.discountRial)] as [string, string]] : []),
    ...(document.taxRial > 0 ? [[t('مالیات', 'Tax'), formatToman(document.taxRial)] as [string, string]] : []),
    ...(document.warehouseName ? [[t('انبار', 'Warehouse'), document.warehouseName] as [string, string]] : []),
    [t('روز پرداخت', 'To be paid on'), jalaliDateLabel(document.paymentDueIso)],
  ];
  return (
    <section className="space-y-2 pt-3 border-t border-[var(--border-hairline)]">
      <div className="text-[12px] font-semibold text-[var(--text-secondary)]">{t('سند', 'Document')}</div>
      <ul aria-label={t('ردیف‌های سند', 'Rows of the document')} className="divide-y divide-[var(--border-hairline)]">
        {rows.items.map((line, index) => (
          <li key={index} className="flex items-baseline justify-between gap-3 py-1.5 tabular-nums">
            <span className="min-w-0">
              <span className="block font-medium text-[var(--text-primary)]">{line.label}</span>
              <span className="block text-[12px] text-[var(--text-secondary)]">
                {`${formatNum(line.qty)} ${line.unit} × ${formatToman(line.unitPriceRial)}`}
              </span>
            </span>
            <span className="shrink-0 font-semibold text-[var(--text-primary)]">{formatToman(line.netRial)}</span>
          </li>
        ))}
      </ul>
      <ListPager paged={rows} />
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 tabular-nums">
        {facts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-[12px] text-[var(--text-secondary)]">{name}</dt>
            <dd className="font-semibold text-[var(--text-primary)] mt-0.5">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
