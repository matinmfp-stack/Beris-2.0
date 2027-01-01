import { useRef, useState } from 'react';
import { LifeBuoy, ShieldAlert } from 'lucide-react';
import { formatToman } from '../../engine/money.ts';
import { toPersianDigits } from '../../engine/persian.ts';
import { useI18n } from '../../i18n/index.tsx';
import { mutateApiJson } from '../../lib/apiClient.ts';
import type { WorkspaceSnapshot } from '../../types/workspace.ts';
import { QuantityInput } from '../forms/QuantityInput.tsx';
import { goToUnreadNumber } from '../forms/TypedNumberInput.tsx';
import { GlassCard } from '../os/GlassPrimitives.tsx';
import { PagedItems } from '../os/ListPager.tsx';
import { statusWord } from './statusWords.ts';
import { useAsyncAction } from './useAsyncAction.ts';

export interface SupportOverview {
  tickets: Array<{
    id: string;
    number: string;
    partyId: string | null;
    partyName: string;
    category: string;
    priority: string;
    status: string;
    subject: string;
    description: string;
    slaDueIso: string | null;
    resolutionNote: string;
    createdAtIso: string;
  }>;
  returns: Array<{
    id: string;
    number: string;
    partyName: string;
    reason: string;
    status: string;
    totalReturnRial: number;
    lines: Array<{ productId: string; productName: string; qty: number; unitPriceRial: number }>;
    createdAtIso: string;
    /** Where the return stands with the invoice that credits the customer. */
    creditState?: 'not_needed' | 'waiting_qc' | 'open' | 'draft' | 'credited';
    creditInvoiceNumber?: string | null;
  }>;
}

interface Props {
  data: SupportOverview | null;
  workspace: WorkspaceSnapshot;
  authToken: string | null;
  onSuccess: (msg: string) => Promise<void>;
  onError: (msg: string) => void;
}

export function SupportReturnsTab({ data, workspace, authToken, onSuccess, onError }: Props) {
  const { lang, t, formatDate } = useI18n();
  const isEn = lang === 'en';
  const fmtNum = (n: number) => (isEn ? String(n) : toPersianDigits(n));

  const [subject, setSubject] = useState('');
  const [priority, setPriority] = useState<'critical' | 'high' | 'medium' | 'low'>('medium');
  const [ticketPartyId, setTicketPartyId] = useState('');

  const [retPartyId, setRetPartyId] = useState('');
  const [retWhId, setRetWhId] = useState('');
  const [retProdId, setRetProdId] = useState('');
  const [retQty, setRetQty] = useState<number | null>(1);
  const returnFormRef = useRef<HTMLDivElement>(null);
  const [retReason, setRetReason] = useState('');

  const warehouses = workspace.warehouses ?? [];
  // With a single warehouse there is nothing to choose; otherwise nothing is chosen for the person.
  const warehouseId = retWhId || (warehouses.length === 1 ? warehouses[0].id : '');
  const customers = workspace.parties.filter((p) => p.type !== 'supplier');

  const { run, isBusy } = useAsyncAction();

  const handleCreateTicket = async () => {
    try {
      await run('ticket', async (idempotencyKey) => {
        await mutateApiJson({
          url: '/api/enterprise/support/tickets',
          method: 'POST',
          token: authToken,
          idempotencyKey,
          body: {
            subject,
            priority,
            partyId: ticketPartyId || null,
          },
        });
        setSubject('');
        await onSuccess(t('تیکت پشتیبانی با موعد SLA ثبت شد ✓', 'Support ticket created with SLA ✓'));
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : t('خطا در ثبت تیکت.', 'Ticket creation failed.'));
    }
  };

  const handleCreateReturn = async () => {
    if (goToUnreadNumber(returnFormRef.current)) return;
    const partyId = retPartyId;
    const product = workspace.products.find((p) => p.id === retProdId);
    if (!partyId || !warehouseId || !product) {
      onError(t('مشتری، انبار و کالا الزامی است.', 'Select customer, warehouse, and product.'));
      return;
    }
    if (retQty === null) {
      onError(t('تعداد مرجوعی را بنویسید.', 'Write the returned quantity.'));
      return;
    }
    try {
      await run('return', async (idempotencyKey) => {
        await mutateApiJson({
          url: '/api/enterprise/support/returns',
          method: 'POST',
          token: authToken,
          idempotencyKey,
          body: {
            partyId,
            warehouseId,
            reason: retReason,
            lines: [{ productId: product.id, qty: retQty }],
          },
        });
        setRetQty(1);
        setRetReason('');
        await onSuccess(
          t(
            'مرجوعی به قرنطینه کنترل کیفیت منتقل شد (موجودی قابل‌فروش افزایش نیافت) ✓',
            'Return routed to quarantine QC (sellable stock unchanged) ✓'
          )
        );
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : t('خطا در ثبت مرجوعی.', 'Return registration failed.'));
    }
  };

  const handleCreditDraft = async (ret: SupportOverview['returns'][number]) => {
    try {
      await run(`credit:${ret.id}`, async (idempotencyKey) => {
        await mutateApiJson({
          url: `/api/enterprise/support/returns/${ret.id}/credit-draft`,
          method: 'POST',
          token: authToken,
          idempotencyKey,
          body: {},
        });
        await onSuccess(
          t(
            `پیش‌نویس فاکتور برگشت ${ret.number} ساخته شد؛ با تأیید آن حساب مشتری بستانکار می‌شود و موجودی دوباره بالا نمی‌رود ✓`,
            `Draft return invoice for ${ret.number} created; confirming it credits the customer without adding stock again ✓`
          )
        );
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : t('خطا در ساخت فاکتور برگشت.', 'Could not create the return invoice.'));
    }
  };

  const creditNote = (ret: SupportOverview['returns'][number]): string | null => {
    if (ret.creditState === 'waiting_qc') return t('فاکتور برگشت: منتظر کنترل کیفیت', 'Return invoice: waiting for QC');
    if (ret.creditState === 'draft') {
      return t(`فاکتور برگشت: پیش‌نویس ${ret.creditInvoiceNumber ?? ''} منتظر تأیید`, `Return invoice: draft ${ret.creditInvoiceNumber ?? ''} awaits confirmation`);
    }
    if (ret.creditState === 'credited') {
      return t(`حساب مشتری با فاکتور ${ret.creditInvoiceNumber ?? ''} بستانکار شد`, `Customer credited by invoice ${ret.creditInvoiceNumber ?? ''}`);
    }
    return null;
  };

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <GlassCard as="section" className="space-y-2.5">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <LifeBuoy className="w-4 h-4 text-[var(--brand-primary)]" />
            <span>{t('ثبت تیکت پشتیبانی با SLA', 'New Support Ticket (SLA)')}</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={t('موضوع شکایت یا درخواست', 'Ticket subject')}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs sm:col-span-2"
            />
            <select
              aria-label={t('طرف‌حساب تیکت', 'Ticket party')}
              value={ticketPartyId}
              onChange={(e) => setTicketPartyId(e.target.value)}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            >
              <option value="">{t('بدون طرف‌حساب', 'No party')}</option>
              {workspace.parties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              value={priority}
              onChange={(e) => setPriority(e.target.value as 'critical' | 'high' | 'medium' | 'low')}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            >
              <option value="critical">{t('بحرانی (SLA: ۱ روز)', 'Critical (1d SLA)')}</option>
              <option value="high">{t('فوری (SLA: ۲ روز)', 'High (2d SLA)')}</option>
              <option value="medium">{t('متوسط (SLA: ۵ روز)', 'Medium (5d SLA)')}</option>
              <option value="low">{t('عادی (SLA: ۵ روز)', 'Low (5d SLA)')}</option>
            </select>
          </div>
          <button
            type="button"
            disabled={isBusy('ticket')}
            onClick={() => void handleCreateTicket()}
            className="min-h-[38px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {t('ثبت تیکت', 'Create Ticket')}
          </button>
        </GlassCard>

        <GlassCard as="section" className="space-y-2.5">
          <h3 className="text-sm font-bold flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-[var(--status-warning)]" />
            <span>{t('ثبت مرجوعی مشتری (ورود به قرنطینه QC)', 'Customer Return (Quarantine QC)')}</span>
          </h3>
          <div ref={returnFormRef} className="grid grid-cols-1 sm:grid-cols-2 items-end gap-2">
            <select
              aria-label={t('مشتری مرجوعی', 'Returning customer')}
              value={retPartyId}
              onChange={(e) => setRetPartyId(e.target.value)}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            >
              {!retPartyId && <option value="">{t('مشتری را انتخاب کنید…', 'Choose the customer…')}</option>}
              {customers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t('انبار مرجوعی', 'Return warehouse')}
              value={warehouseId}
              onChange={(e) => setRetWhId(e.target.value)}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            >
              {!warehouseId && <option value="">{t('انبار را انتخاب کنید…', 'Choose the warehouse…')}</option>}
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
            <select
              aria-label={t('کالای مرجوعی', 'Returned goods')}
              value={retProdId}
              onChange={(e) => setRetProdId(e.target.value)}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs"
            >
              {!retProdId && <option value="">{t('کالا را انتخاب کنید…', 'Choose the goods…')}</option>}
              {workspace.products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <QuantityInput
              label={t('تعداد مرجوعی', 'Qty')}
              min={1}
              value={retQty}
              onChange={setRetQty}
              className="w-full mt-1 min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
            />
            <input
              value={retReason}
              onChange={(e) => setRetReason(e.target.value)}
              placeholder={t('دلیل مرجوعی (الزامی)', 'Return reason (required)')}
              className="min-h-[38px] rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 text-xs sm:col-span-2"
            />
          </div>
          <button
            type="button"
            disabled={isBusy('return')}
            onClick={() => void handleCreateReturn()}
            className="min-h-[38px] px-4 rounded-xl bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
          >
            {t('ثبت مرجوعی در قرنطینه', 'Register Quarantine Return')}
          </button>
        </GlassCard>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <GlassCard as="section" className="space-y-2.5">
          <h3 className="text-sm font-bold">
            {t('تیکت‌های پشتیبانی', 'Support Tickets')} ({fmtNum(data?.tickets.length ?? 0)})
          </h3>
          {(data?.tickets.length ?? 0) === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              {t('هنوز تیکتی ثبت نشده است.', 'No support tickets yet.')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] text-xs">
              <PagedItems items={data?.tickets ?? []}>{(tk) => (
                <div key={tk.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold">{tk.number}</span> · {tk.subject}
                    <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">
                      {tk.partyName || t('داخلی', 'Internal')} · {statusWord(t, tk.priority)} · {statusWord(t, tk.status)}
                      {tk.slaDueIso ? ` · ${t('مهلت پاسخ', 'Due')}: ${formatDate(tk.slaDueIso)}` : ''}
                    </div>
                  </div>
                  {tk.status !== 'resolved' && tk.status !== 'closed' && (
                    <button
                      type="button"
                      disabled={isBusy(`resolve:${tk.id}`)}
                      onClick={async () => {
                        try {
                          await run(`resolve:${tk.id}`, async (idempotencyKey) => {
                            await mutateApiJson({
                              url: `/api/enterprise/support/tickets/${tk.id}/status`,
                              method: 'POST',
                              token: authToken,
                              idempotencyKey,
                              body: { status: 'resolved', resolutionNote: 'بررسی و حل شد' },
                            });
                            await onSuccess(t(`تیکت ${tk.number} حل شد ✓`, `${tk.number} resolved ✓`));
                          });
                        } catch (err) {
                          onError(err instanceof Error ? err.message : t('خطا در بستن تیکت.', 'Resolve failed.'));
                        }
                      }}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[var(--status-success)]/15 text-[var(--status-success)] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {t('حل شد', 'Resolve')}
                    </button>
                  )}
                </div>
              )}</PagedItems>
            </div>
          )}
        </GlassCard>

        <GlassCard as="section" className="space-y-2.5">
          <h3 className="text-sm font-bold">
            {t('مرجوعی‌های قرنطینه‌شده', 'Quarantined Returns')} ({fmtNum(data?.returns.length ?? 0)})
          </h3>
          {(data?.returns.length ?? 0) === 0 ? (
            <p className="text-xs text-[var(--text-secondary)]">
              {t('هنوز مرجوعی‌ای ثبت نشده است.', 'No customer returns yet.')}
            </p>
          ) : (
            <div className="divide-y divide-[var(--border-hairline)] text-xs">
              <PagedItems items={data?.returns ?? []} pageSize={6}>{(ret) => (
                <div key={ret.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold">{ret.number}</span> · {ret.partyName} · {formatToman(ret.totalReturnRial)}
                    <div className="text-[12px] text-[var(--text-secondary)]">
                      {statusWord(t, ret.status)} · {ret.reason} — {t('برای آزادسازی به تب تدارکات/QC بروید', 'Release from Procurement/QC tab')}
                    </div>
                    {creditNote(ret) && <div className="text-[12px] text-[var(--text-secondary)] tabular-nums">{creditNote(ret)}</div>}
                  </div>
                  {ret.creditState === 'open' && (
                    <button
                      type="button"
                      disabled={isBusy(`credit:${ret.id}`)}
                      onClick={() => void handleCreditDraft(ret)}
                      className="min-h-[30px] px-2.5 rounded-lg bg-[var(--status-success)]/15 text-[var(--status-success)] font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {t('ساخت فاکتور برگشت', 'Create return invoice')}
                    </button>
                  )}
                </div>
              )}</PagedItems>
            </div>
          )}
        </GlassCard>
      </div>
    </div>
  );
}
