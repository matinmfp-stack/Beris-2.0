import { useEffect, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { formatToman } from '../engine/money.ts';
import { useI18n } from '../i18n/index.tsx';
import { fetchApiJson } from '../lib/apiClient.ts';
import { statusWord } from './enterprise/statusWords.ts';
import { quietButton } from './LabeledForm.tsx';
import { PagedItems } from './os/ListPager.tsx';
import { ReverseWithReason } from './ReverseWithReason.tsx';

export interface SettlementPayment {
  id: string;
  direction: string;
  partyName: string;
  dateIso: string;
  method: string;
  totalAmountRial: number;
  unallocatedAmountRial: number;
  status: string;
}

/** What was received and paid, each with its way back. `onReverse` is absent for who may not take one back. */
export function SettlementList({
  payments,
  onReverse,
}: {
  payments: SettlementPayment[];
  onReverse?: (paymentId: string, reason: string) => Promise<void>;
}) {
  const { t, formatDate } = useI18n();
  if (payments.length === 0) {
    return <p className="text-xs text-[var(--text-secondary)]">{t('هنوز دریافت یا پرداختی ثبت نشده است.', 'Nothing has been received or paid yet.')}</p>;
  }
  return (
    <div className="divide-y divide-[var(--border-hairline)] text-xs tabular-nums">
      <PagedItems items={payments}>{(p) => {
        const received = p.direction === 'receive';
        const what = received ? t(`دریافت از ${p.partyName}`, `receipt from ${p.partyName}`) : t(`پرداخت به ${p.partyName}`, `payment to ${p.partyName}`);
        return (
          <div key={p.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="font-bold">{p.partyName}</span>
              <span className="text-[var(--text-secondary)]">
                {' · '}{received ? t('دریافت', 'Receipt') : t('پرداخت', 'Payment')}
                {' · '}{statusWord(t, p.method)}
                {' · '}{t('کل:', 'Total:')} {formatToman(p.totalAmountRial)}
                {' · '}{t('آزاد:', 'Unalloc:')} {formatToman(p.unallocatedAmountRial)}
              </span>
              <div className="text-[12px] text-[var(--text-secondary)]">{statusWord(t, p.status)} · {formatDate(p.dateIso)}</div>
            </div>
            {onReverse && p.status === 'posted' && (
              <ReverseWithReason
                what={what}
                label={t(`برگرداندن ${what}`, `Reverse the ${what}`)}
                note={t(
                  `سندی برعکس این ${received ? 'دریافت' : 'پرداخت'} به مبلغ ${formatToman(p.totalAmountRial)} به تاریخ امروز ثبت می‌شود و فاکتورهایی که با آن تسویه شده بود دوباره باز می‌شود. اگر چکی همراهش ثبت شده، آن هم باطل می‌شود. خود سند پاک نمی‌شود.`,
                  `An entry opposite to this ${formatToman(p.totalAmountRial)} is posted today and the invoices it settled are open again. A cheque recorded with it is cancelled too. The document itself stays.`
                )}
                onReverse={(reason) => onReverse(p.id, reason)}
              />
            )}
          </div>
        );
      }}</PagedItems>
    </div>
  );
}

/** The same list for a page that does not hold it: fetched when it is opened, and again when the books change. */
export function RecordedSettlements({
  token,
  changed,
  onReverse,
}: {
  token: string;
  /** Anything that is replaced when the books change. */
  changed: unknown;
  onReverse: (paymentId: string, reason: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [data, setData] = useState<{ payments: SettlementPayment[]; canReverse: boolean } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetchApiJson<{ payments: SettlementPayment[]; canReverse: boolean }>({ url: '/api/enterprise/settlements', token, signal: controller.signal })
      .then((answer) => {
        if (controller.signal.aborted) return;
        setData(answer);
        setProblem(null);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setProblem(err instanceof Error && err.message ? err.message : '');
      });
    return () => controller.abort();
  }, [open, token, changed, attempt]);

  const takeBack = async (paymentId: string, reason: string) => {
    await onReverse(paymentId, reason);
    setAttempt((n) => n + 1);
  };

  return (
    <section className="glass-card p-5 space-y-3" aria-label={t('دریافت‌ها و پرداخت‌های ثبت‌شده', 'Recorded receipts and payments')}>
      <button type="button" className="details-toggle" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        <span>{t('دریافت‌ها و پرداخت‌های ثبت‌شده', 'Recorded receipts and payments')}</span>
        <ChevronDown className="w-4 h-4" aria-hidden="true" />
      </button>
      {open && problem !== null && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-[var(--status-danger)]">
          <span>{problem || t('فهرست دریافت‌ها و پرداخت‌ها خوانده نشد.', 'The list could not be read.')}</span>
          <button type="button" className={quietButton} onClick={() => setAttempt((n) => n + 1)}>{t('تلاش دوباره', 'Try again')}</button>
        </div>
      )}
      {open && data && <SettlementList payments={data.payments} onReverse={data.canReverse ? takeBack : undefined} />}
      {open && !data && problem === null && <p className="text-xs text-[var(--text-secondary)]">{t('در حال خواندن…', 'Loading…')}</p>}
    </section>
  );
}
