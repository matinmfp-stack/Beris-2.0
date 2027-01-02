import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { DateInput } from './forms/DateInput.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { SearchSelect, type SelectOption } from './forms/SearchSelect.tsx';
import { goToUnreadNumber } from './forms/TypedNumberInput.tsx';
import { exitFast, materialise } from '../lib/motion.ts';
import { AlertCircle, CheckCircle2, CreditCard, Info, X } from 'lucide-react';
import { computePartyBalance, invoiceOpenBalanceRial, validateSayadId } from '../engine/accounting.ts';
import { addDaysIso, jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type {
  CheckRecord,
  CheckStatus,
  ComputedInvoice,
  InvoiceRecord,
  InvoiceType,
  Party,
  Product,
  SourceTrace,
  UserAccount,
} from '../engine/types.ts';
import { SourceTraceButton } from './SourceTraceButton.tsx';
import { ChequeBounceForm, ChequeReturnForm, type ChequeBounce } from './ChequeBounceForm.tsx';
import { ReverseWithReason } from './ReverseWithReason.tsx';
import { chequeClearedQuestion, chequeStatusLabel, chequeStepBackNote } from './chequeWords.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { wasSentBack, type HeldDrafts } from '../engine/approvals.ts';
import { invoiceStages } from '../engine/documentStages.ts';
import { DocumentStages } from './os/DocumentStages.tsx';
import { ConfirmAction } from './os/ConfirmAction.tsx';
import { useFormDialog } from './os/useFormDialog.tsx';
import { PriceChangeNote } from './invoice/PriceChangeNote.tsx';
import { ReverseInvoice } from './ReverseInvoice.tsx';
import { PagedItems } from './os/ListPager.tsx';
import { SaleCreditLine } from './os/SaleCreditLine.tsx';
import { RecordTalkInline } from './spaces/RecordTalks.tsx';

export type DetailPanelItem =
  | { kind: 'trace'; trace: SourceTrace }
  | { kind: 'check'; check: CheckRecord }
  /** `askReverse` opens it with the reversal question already shown. */
  | { kind: 'invoice'; invoice: InvoiceRecord; askReverse?: boolean }
  | null;

interface DetailPanelProps {
  item: DetailPanelItem;
  parties: Party[];
  checks: CheckRecord[];
  onClose: () => void;
  onChangeCheckStatus: (checkId: string, nextStatus: CheckStatus, endorsedToPartyId?: string, bounce?: ChequeBounce) => Promise<void>;
  /** Takes back the last step of a cheque; absent when this person may not. */
  onStepBackCheck?: (check: CheckRecord, reason: string) => Promise<void>;
  onSendReminder: (partyId: string, channel: 'sms' | 'bale' | 'eitaa', tone: 'ملایم' | 'رسمی' | 'قاطع', body: string) => Promise<void>;
  onConfirmDraft: (invoiceId: string) => Promise<void | false>;
  onSendAgain?: (invoiceId: string) => Promise<void>;
  onDiscardDraft?: (invoiceId: string) => Promise<void>;
  /** Left out for a person who may not take a posted document back. */
  onReverseInvoice?: (invoiceId: string, reason: string) => Promise<void>;
  products?: Product[];
  /** Names of who made and approved a document. */
  users?: Array<Pick<UserAccount, 'id' | 'name'>>;
  heldDrafts?: HeldDrafts;
}

export function DetailPanel({
  item,
  parties,
  checks,
  onClose,
  onChangeCheckStatus,
  onStepBackCheck,
  onSendReminder,
  onConfirmDraft,
  onSendAgain,
  onDiscardDraft,
  onReverseInvoice,
  products,
  users,
  heldDrafts,
}: DetailPanelProps) {
  const held = item?.kind === 'invoice' ? heldDrafts?.[item.invoice.id] : undefined;
  const [endorsePartyId, setEndorsePartyId] = useState(parties.find((p) => p.type === 'supplier')?.id ?? parties[0]?.id ?? '');
  const { run: runOnce, isBusy: isRunning } = useAsyncAction();
  const [chequeError, setChequeError] = useState<{ checkId: string; message: string } | null>(null);
  const chequeBusy = isRunning('cheque');
  const changeCheque = async (checkId: string, nextStatus: CheckStatus, endorsedToPartyId?: string, bounce?: ChequeBounce) => {
    setChequeError(null);
    try {
      await runOnce('cheque', () => onChangeCheckStatus(checkId, nextStatus, endorsedToPartyId, bounce));
    } catch (err) {
      setChequeError({ checkId, message: err instanceof Error ? err.message : 'تغییر وضعیت چک انجام نشد.' });
    }
  };
  const today = todayIsoDate();
  const reduced = useReducedMotion();
  const surface = materialise(reduced);
  // The panel sits on the left edge: it slides in from there and leaves the same way.
  const edgeX = reduced ? 0 : -48;
  const detailRef = useRef<HTMLElement>(null);
  const { dialogProps } = useFormDialog({ open: item !== null, panelRef: detailRef, onClose, reading: true });

  return (
    <AnimatePresence>
      {item && (
        <>
          {/* Backdrop: the panel floats over the page at every width, and a click outside closes it. */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: exitFast }}
            onClick={onClose}
            className="scrim-blur fixed inset-0 bg-black/35 backdrop-blur-xs z-50"
          />

          {/* Left-edge panel. It is drawn after the whole page, so it must stay fixed: in the page's flow it
              would land below the last screenful and opening a document would look like nothing happened. */}
          <motion.aside
            initial={{ ...surface.initial, x: edgeX }}
            animate={{ ...surface.animate, x: 0 }}
            exit={{ ...surface.exit, x: edgeX }}
            ref={detailRef}
            {...dialogProps}
            aria-label="جزئیات انتخاب‌شده"
            className="mac-glass-window fixed top-0 left-0 bottom-0 w-full max-w-[360px] z-50 frosted-surface border-r border-[var(--border-hairline)] p-5 overflow-y-auto"
          >
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-[var(--border-hairline)]">
              <div className="font-semibold text-sm flex items-center gap-2">
                <Info className="w-4 h-4 text-[var(--brand-primary)]" />
                <span>
                  {item.kind === 'trace'
                    ? 'منبع و فرمول عدد'
                    : item.kind === 'check'
                      ? 'پرونده چک'
                      : 'جزئیات فاکتور'}
                </span>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="بستن پنل جزئیات"
                className="w-9 h-9 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {item.kind === 'trace' && (
              <div className="space-y-4">
                <div className="text-base font-bold">{item.trace.label}</div>
                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-1.5">
                  <div className="text-xs text-[var(--text-secondary)]">فرمول قطعی محاسبه:</div>
                  <div className="text-sm font-medium leading-relaxed">{item.trace.formula}</div>
                </div>
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-[var(--text-secondary)]">جزئیات و اسناد پشتیبان:</div>
                  {item.trace.details.map((d, i) => (
                    <div key={i} className="text-sm p-2.5 rounded-xl bg-[var(--bg-canvas)]/70 tabular-nums">
                      {d}
                    </div>
                  ))}
                  {(item.trace.actorName || item.trace.timestampIso || item.trace.lineRef) && (
                    <div className="p-2.5 rounded-xl bg-[var(--brand-primary-soft)]/50 text-xs text-[var(--text-secondary)] space-y-1 tabular-nums">
                      {item.trace.actorName && <div>ثبت‌کننده / بررسی‌کننده: {item.trace.actorName}</div>}
                      {item.trace.timestampIso && <div>زمان ثبت: {jalaliDateLabel(item.trace.timestampIso.slice(0, 10))}</div>}
                      {item.trace.lineRef && <div>مرجع ردیف / صفحه: {item.trace.lineRef}</div>}
                    </div>
                  )}
                  {item.trace.documentIds.length > 0 && (
                    <div className="text-xs text-[var(--text-secondary)] pt-2">
                      شناسه اسناد: {item.trace.documentIds.join('، ')}
                    </div>
                  )}
                </div>
              </div>
            )}

            {item.kind === 'check' && (() => {
              const c = item.check;
              const checkParty = parties.find((p) => p.id === c.partyId);
              const pSummary = checkParty ? computePartyBalance(checkParty, [], checks, [], today) : undefined;
              const endorseTo = endorsePartyId !== c.partyId ? endorsePartyId : (parties.find((p) => p.id !== c.partyId)?.id ?? '');
              return (
                <div className="space-y-4">
                  <div>
                    <div className="text-lg font-bold">{c.partyName}</div>
                    <div className="text-2xl font-bold text-[var(--brand-primary)] mt-1 tabular-nums">
                      {formatToman(c.amountRial)}
                    </div>
                    <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
                      سریال {toPersianDigits(c.serialNumber)} · {c.bankName} · سررسید {jalaliDateLabel(c.dueDateIso)}
                    </div>
                  </div>

                  {/* Customer Risk Ring */}
                  {pSummary && (
                    <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] flex items-center gap-3">
                      <div className="relative w-12 h-12 shrink-0 flex items-center justify-center">
                        <svg className="w-12 h-12 -rotate-90" viewBox="0 0 36 36">
                          <circle cx="18" cy="18" r="15" fill="none" stroke="currentColor" strokeWidth="3" className="text-black/10 dark:text-white/10" />
                          <circle
                            cx="18"
                            cy="18"
                            r="15"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="3"
                            strokeDasharray={`${pSummary.riskScore}, 100`}
                            className={
                              pSummary.riskLevel === 'بالا'
                                ? 'text-[var(--status-danger)]'
                                : pSummary.riskLevel === 'متوسط'
                                  ? 'text-[var(--status-warning)]'
                                  : 'text-[var(--status-success)]'
                            }
                          />
                        </svg>
                        <span className="absolute text-xs font-bold tabular-nums">{toPersianDigits(pSummary.riskScore)}</span>
                      </div>
                      <div className="text-xs">
                        <div className="font-semibold">امتیاز ریسک مشتری: {pSummary.riskLevel}</div>
                        <div className="text-[var(--text-secondary)] mt-0.5 tabular-nums">
                          چک برگشتی: {toPersianDigits(pSummary.bouncedChecksCount)} · تأخیر: {toPersianDigits(pSummary.maxOverdueDays)} روز
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="p-3 rounded-xl bg-[var(--bg-canvas)] text-xs space-y-1 tabular-nums">
                    <div>شناسه صیاد (۱۶ رقم): {toPersianDigits(c.sayadId)}</div>
                    <div>وضعیت فعلی: {chequeStatusLabel(c)}</div>
                    {c.status === 'bounced' && c.bounceReason && (
                      <div>برگشت: {c.bouncedDateIso ? `${jalaliDateLabel(c.bouncedDateIso)} · ` : ''}{c.bounceReason}</div>
                    )}
                    {c.status === 'returned' && c.returnedReason && (
                      <div>{chequeStatusLabel(c)}: {c.returnedDateIso ? `${jalaliDateLabel(c.returnedDateIso)} · ` : ''}{c.returnedReason}</div>
                    )}
                    {c.endorsedToPartyName && <div>واگذار شده به: {c.endorsedToPartyName}</div>}
                  </div>

                  {/* Status Flow Actions */}
                  {(c.status === 'in_flow' || c.status === 'deposited' || c.status === 'bounced' || c.status === 'endorsed') && (
                    <div className="space-y-2 pt-2">
                      <div className="text-xs font-semibold text-[var(--text-secondary)]">تغییر وضعیت در چرخه چک:</div>
                      {c.status === 'in_flow' && (
                        <button
                          type="button"
                          disabled={chequeBusy}
                          onClick={() => void changeCheque(c.id, 'deposited')}
                          className="w-full disabled:opacity-50 min-h-[40px] rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
                        >
                          خواباندن چک به بانک
                        </button>
                      )}
                      {c.status !== 'endorsed' && (
                        <ConfirmAction
                          key={`cleared:${c.id}`}
                          disabled={chequeBusy}
                          question={chequeClearedQuestion(c)}
                          confirmLabel="بله، وصول شد"
                          onConfirm={() => onChangeCheckStatus(c.id, 'cleared')}
                          className="w-full min-h-[42px] rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                        >
                          تأیید وصول شدن چک ✓
                        </ConfirmAction>
                      )}
                      {c.status !== 'bounced' && (
                        <ChequeBounceForm
                          key={`bounced:${c.id}`}
                          check={c}
                          disabled={chequeBusy}
                          onConfirm={(bounce) => changeCheque(c.id, 'bounced', undefined, bounce)}
                        />
                      )}
                      {(c.status === 'in_flow' || c.status === 'bounced') && (
                        <ChequeReturnForm
                          key={`returned:${c.id}`}
                          check={c}
                          disabled={chequeBusy}
                          onConfirm={(event) => changeCheque(c.id, 'returned', undefined, event)}
                        />
                      )}
                      {c.status === 'in_flow' && c.direction === 'receivable' && parties.length > 1 && (
                        <div className="p-3 rounded-xl bg-[var(--bg-canvas)] space-y-2">
                          <label htmlFor="quick-endorseTo" className="text-xs font-medium">واگذاری (ظهرنویسی) به:</label>
                          <select
                            id="quick-endorseTo"
                            value={endorseTo}
                            onChange={(e) => setEndorsePartyId(e.target.value)}
                            className="w-full px-2.5 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-xs"
                          >
                            {parties.filter((p) => p.id !== c.partyId).map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={chequeBusy}
                            onClick={() => void changeCheque(c.id, 'endorsed', endorseTo)}
                            className="w-full disabled:opacity-50 min-h-[38px] rounded-full bg-[var(--brand-gold)] text-white text-xs font-medium cursor-pointer"
                          >
                            ثبت واگذاری چک
                          </button>
                        </div>
                      )}
                      {chequeError?.checkId === c.id && (
                        <p role="alert" className="text-xs text-[var(--status-danger)]">
                          {chequeError.message}
                        </p>
                      )}
                    </div>
                  )}

                  {onStepBackCheck && chequeStepBackNote(c) && (
                    c.status === 'in_flow' && (c.invoiceId || c.settlementPaymentId) ? (
                      <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                        این چک همراه {c.invoiceId ? 'یک فاکتور' : 'یک دریافت یا پرداخت'} ثبت شده است؛ اگر اشتباه است، همان سند را برگردانید.
                      </p>
                    ) : (
                      <ReverseWithReason
                        key={`back:${c.id}:${c.status}`}
                        what="چک"
                        label={c.status === 'in_flow' ? 'باطل‌کردن ثبت این چک' : 'اصلاح آخرین گام'}
                        buttonText={c.status === 'in_flow' ? 'باطل‌کردن ثبت این چک' : 'اصلاح آخرین گام'}
                        submitLabel={c.status === 'in_flow' ? 'بله، باطل شود' : 'بله، برگردانده شود'}
                        note={chequeStepBackNote(c) ?? undefined}
                        buttonClass="w-full min-h-[40px] rounded-full border border-[var(--border-hairline)] text-[var(--text-secondary)] text-xs font-medium cursor-pointer"
                        onReverse={(reason) => onStepBackCheck(c, reason)}
                      />
                    )
                  )}

                  {c.direction === 'receivable' && (
                    <button
                      type="button"
                      onClick={() =>
                        onSendReminder(
                          c.partyId,
                          'sms',
                          'رسمی',
                          `با سلام، یادآوری سررسید چک شماره ${c.serialNumber} به مبلغ ${formatToman(
                            c.amountRial
                          )} در تاریخ ${jalaliDateLabel(c.dueDateIso)}.`
                        )
                      }
                      className="w-full min-h-[40px] rounded-full bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-xs font-medium cursor-pointer"
                    >
                      ثبت و کپی متن یادآوری
                    </button>
                  )}
                </div>
              );
            })()}

            {item.kind === 'invoice' && (
              <div className="space-y-4">
                <div>
                  <div className="text-xs text-[var(--text-secondary)]">{item.invoice.number}</div>
                  <div className="text-lg font-bold mt-0.5">{item.invoice.partyName}</div>
                  <div className="text-xs text-[var(--text-secondary)] mt-1 tabular-nums">
                    صدور: {jalaliDateLabel(item.invoice.issueDateIso)} · سررسید: {jalaliDateLabel(item.invoice.dueDateIso)}
                  </div>
                </div>

                {/* What colleagues wrote about this invoice; it opens here, in the panel. */}
                <RecordTalkInline key={item.invoice.id} type="invoice" id={item.invoice.id} />

                <div className="space-y-2">
                  <PagedItems items={item.invoice.lines} pageSize={6} resetKey={item.invoice.id}>{(l, idx) => (
                    <div key={idx} className="p-2.5 rounded-xl bg-[var(--bg-canvas)] text-xs flex items-center justify-between tabular-nums">
                      <div>
                        <div className="font-medium">{l.description}</div>
                        <div className="text-[var(--text-secondary)]">
                          {toPersianDigits(l.qty)} {l.unit} × {formatToman(l.unitPriceRial)}
                        </div>
                      </div>
                      <div className="font-semibold">{formatToman(l.netRial)}</div>
                    </div>
                  )}</PagedItems>
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] space-y-1 text-sm tabular-nums">
                  <div className="flex justify-between">
                    <span className="text-[var(--text-secondary)]">جمع کل:</span>
                    <span className="font-bold text-[var(--brand-primary)]">{formatToman(item.invoice.grandTotalRial)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[var(--text-secondary)]">پرداخت‌شده:</span>
                    <span>{formatToman(item.invoice.paidTotalRial)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-[var(--text-secondary)]">مانده نسیه:</span>
                    <span>{formatToman(invoiceOpenBalanceRial(item.invoice))}</span>
                  </div>
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)]">
                  <DocumentStages stages={invoiceStages(item.invoice, users)} />
                </div>

                {wasSentBack(item.invoice) && item.invoice.approval && (
                  <div className="space-y-2.5">
                    <p className="p-3 rounded-xl bg-[var(--status-danger)]/10 text-[var(--status-danger)] text-xs leading-relaxed">
                      {item.invoice.approval.decidedByName} این سند را{' '}
                      {item.invoice.status === 'rejected' ? 'رد کرد' : 'برای اصلاح برگرداند'}: «{item.invoice.approval.reason}»
                    </p>
                    {onSendAgain && (
                      <button
                        type="button"
                        onClick={() => void onSendAgain(item.invoice.id)}
                        className="w-full min-h-[42px] rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer"
                      >
                        فرستادن دوباره برای تأیید
                      </button>
                    )}
                    {onDiscardDraft && (
                      <ConfirmAction
                        question="این سند ثبت نشده است. حذف شود؟"
                        confirmLabel="بله، حذف شود"
                        onConfirm={() => onDiscardDraft(item.invoice.id)}
                        className="w-full min-h-[40px] rounded-full border border-[var(--border-hairline)] text-xs font-medium cursor-pointer"
                      >
                        حذف پیش‌نویس
                      </ConfirmAction>
                    )}
                  </div>
                )}
                {item.invoice.priceChange && <PriceChangeNote change={item.invoice.priceChange} className="rounded-xl bg-[var(--bg-canvas)] p-3" />}
                {item.invoice.status === 'draft' && <SaleCreditLine sale={{ invoiceId: item.invoice.id }} />}
                {held && (
                  <p role="note" className="p-3 rounded-xl bg-[var(--bg-canvas)] text-xs leading-relaxed text-[var(--text-secondary)]">
                    منتظر تأیید همکار: {held.reasonFa}
                  </p>
                )}
                {item.invoice.status === 'draft' && !held && !wasSentBack(item.invoice) && (item.invoice.docKind ?? 'invoice') === 'invoice' && (
                  <button
                    type="button"
                    onClick={() => onConfirmDraft(item.invoice.id)}
                    className="w-full min-h-[42px] rounded-full bg-[var(--brand-primary)] text-white text-xs font-semibold cursor-pointer"
                  >
                    تأیید و ثبت قطعی
                  </button>
                )}
                {item.invoice.status === 'confirmed' && onReverseInvoice && (
                  <ReverseInvoice
                    key={item.invoice.id}
                    invoice={item.invoice}
                    products={products}
                    checks={checks}
                    startOpen={item.askReverse}
                    onReverse={onReverseInvoice}
                  />
                )}
              </div>
            )}
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}

export interface AssistantDraftPreview {
  type: InvoiceType;
  partyId: string;
  partyName: string;
  issueDateIso: string;
  dueDateIso: string;
  paymentMode: 'cash' | 'bank' | 'credit' | 'check';
  computed: ComputedInvoice;
  providerName: string;
}

export function CommandDraftSheet({
  open,
  draft,
  clarifyingQuestion,
  queryMessage,
  onClose,
  onConfirm,
  onInspectTrace,
}: {
  open: boolean;
  draft: AssistantDraftPreview | null;
  clarifyingQuestion: string | null;
  queryMessage: string | null;
  onClose: () => void;
  onConfirm: (draft: AssistantDraftPreview, asDraftOnly: boolean) => Promise<void>;
  onInspectTrace: (trace: SourceTrace) => void;
}) {
  const [busy, setBusy] = useState(false);
  const reduced = useReducedMotion();
  const surface = materialise(reduced);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: exitFast }}
            onClick={onClose}
            className="scrim-blur fixed inset-0 bg-black/40 backdrop-blur-xs z-50"
          />
          <motion.div
            {...surface}
            style={{ transformOrigin: '50% 100%' }}
            className="mac-glass-window fixed bottom-0 left-0 right-0 sm:max-w-xl sm:mx-auto sm:bottom-6 sm:rounded-3xl rounded-t-3xl frosted-surface border border-[var(--border-hairline)] p-5 z-50"
          >
            <div className="w-10 h-1.5 bg-black/15 dark:bg-white/20 rounded-full mx-auto mb-4 sm:hidden" />

            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold px-2.5 py-1 rounded-full bg-[var(--brand-gold-soft)] text-[var(--brand-gold)]">
                  پیش‌نویس دستیار
                </span>
                {draft && <span className="text-xs text-[var(--text-secondary)]">{draft.providerName}</span>}
              </div>
              <button type="button" onClick={onClose} className="w-8 h-8 rounded-full flex items-center justify-center cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>

            {clarifyingQuestion && (
              <div className="space-y-3 py-2">
                <div className="text-base font-semibold">{clarifyingQuestion}</div>
                <p className="text-xs text-[var(--text-secondary)]">
                  دستیار برای حفظ دقت حسابداری، در موارد مبهم حدس نمی‌زند. دستور را کامل‌تر در نوار پایین بنویسید.
                </p>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[42px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-sm font-medium cursor-pointer"
                >
                  متوجه شدم
                </button>
              </div>
            )}

            {queryMessage && (
              <div className="space-y-3 py-2">
                <div className="text-base font-bold text-[var(--brand-primary)]">{queryMessage}</div>
                <button
                  type="button"
                  onClick={onClose}
                  className="min-h-[42px] px-5 rounded-full bg-[var(--brand-primary)] text-white text-sm font-medium cursor-pointer"
                >
                  بستن
                </button>
              </div>
            )}

            {draft && (
              <div className="space-y-4">
                <div>
                  <div className="text-lg font-bold">
                    {draft.type === 'sale' ? 'پیش‌نویس فاکتور فروش' : 'پیش‌نویس فاکتور خرید'} — {draft.partyName}
                  </div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                    صدور: {jalaliDateLabel(draft.issueDateIso)} · سررسید: {jalaliDateLabel(draft.dueDateIso)}
                  </div>
                </div>

                <div className="space-y-2 max-h-48 overflow-y-auto">
                  {draft.computed.lines.map((l, idx) => (
                    <div key={idx} className="p-3 rounded-xl bg-[var(--bg-canvas)] flex justify-between items-center text-sm tabular-nums">
                      <div>
                        <div className="font-medium">{l.description}</div>
                        <div className="text-xs text-[var(--text-secondary)]">
                          {toPersianDigits(l.qty)} {l.unit} × {formatToman(l.unitPriceRial)}
                        </div>
                      </div>
                      <div className="font-semibold">{formatToman(l.netRial)}</div>
                    </div>
                  ))}
                </div>

                <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium">جمع کل (موتور قطعی):</span>
                    <SourceTraceButton trace={draft.computed.trace} onInspect={onInspectTrace} />
                  </div>
                  <span className="text-lg font-bold text-[var(--brand-primary)] tabular-nums">
                    {formatToman(draft.computed.grandTotalRial)}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onConfirm(draft, false);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="flex-1 min-h-[44px] rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-semibold cursor-pointer"
                  >
                    {busy ? 'در حال ثبت...' : 'تأیید و ثبت'}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={async () => {
                      setBusy(true);
                      try {
                        await onConfirm(draft, true);
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
                  >
                    ذخیره به‌عنوان پیش‌نویس
                  </button>
                  <button
                    type="button"
                    onClick={onClose}
                    className="min-h-[44px] px-4 rounded-full text-xs font-medium text-[var(--status-danger)] cursor-pointer"
                  >
                    لغو
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

export interface CheckPrefill {
  partyId?: string;
  partyName?: string;
  partyConfidence?: number;
  sayadId?: string;
  sayadConfidence?: number;
  serialNumber?: string;
  bankName?: string;
  amountRial?: number;
  amountConfidence?: number;
  dueDateIso?: string;
  dateConfidence?: number;
  /** Parts the photo did not give (serialNumber, bankName, dueDateIso): the person fills them in. */
  missingFields?: string[];
  providerName?: string;
}

/** Below this a part read from a photo has to be corrected or confirmed by a person. */
const PHOTO_CONFIDENCE_FLOOR = 0.85;
const MISSING_CHEQUE_FIELD_FA: Record<string, string> = {
  amountRial: 'مبلغ',
  serialNumber: 'شماره سریال',
  bankName: 'نام بانک',
  dueDateIso: 'تاریخ سررسید',
};

/** An expense read from a typed or spoken command: shown in the form, posted only by the person. */
export interface ExpensePrefill {
  title: string;
  amountRial: number;
  paymentSource: 'cash' | 'bank';
}

export type QuickModalKind =
  | 'sale'
  | 'purchase'
  | 'sale_return'
  | 'purchase_return'
  | 'check'
  | 'expense'
  | 'party'
  | 'settlement'
  | 'product'
  | 'help'
  | null;

/** Suggestions only: an expense without a category is kept as «عمومی». */
const EXPENSE_CATEGORIES = [
  'اجاره', 'قبوض و اینترنت', 'حمل‌ونقل', 'ملزومات', 'تعمیر و نگهداری', 'تبلیغات', 'پذیرایی', 'مالیات و عوارض', 'کارمزد بانکی',
];

export function QuickActionModal({
  modalType,
  parties,
  products,
  initialPartyId,
  prefillCheck,
  prefillExpense,
  onClose,
  onSubmitCheck,
  onSubmitExpense,
  onSubmitParty,
  onSubmitSettlement,
  onSubmitProduct,
  onRestartOnboarding,
}: {
  /** An invoice or a return is not written here: it has its own screen (`InvoiceEditor`). */
  modalType: Exclude<QuickModalKind, InvoiceType>;
  parties: Party[];
  products: Product[];
  initialPartyId?: string;
  prefillCheck?: CheckPrefill | null;
  prefillExpense?: ExpensePrefill | null;
  onClose: () => void;
  onSubmitCheck: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitExpense: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitParty: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitSettlement?: (payload: Record<string, unknown>) => Promise<void>;
  onSubmitProduct?: (payload: Record<string, unknown>) => Promise<void>;
  onRestartOnboarding?: () => void;
}) {
  const today = todayIsoDate();
  const [partyId, setPartyId] = useState(initialPartyId || '');

  // Check state
  const [chequeDirection, setChequeDirection] = useState<CheckRecord['direction']>('receivable');
  const [sayadId, setSayadId] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [bankName, setBankName] = useState('');
  const [checkAmountRial, setCheckAmountRial] = useState<number | null>(null);
  const [checkDueDays, setCheckDueDays] = useState<number | null>(null);
  // A cheque read from a photo keeps the date written on it; the person says it matches before it is posted.
  const [checkDueDateIso, setCheckDueDateIso] = useState('');
  const [checkComparedWithPhoto, setCheckComparedWithPhoto] = useState(false);

  // Expense state
  const [expTitle, setExpTitle] = useState('');
  const [expCategory, setExpCategory] = useState('');
  const [expAmountRial, setExpAmountRial] = useState<number | null>(null);
  const [expSource, setExpSource] = useState<'cash' | 'bank'>('cash');

  // Party state
  const [newPartyName, setNewPartyName] = useState('');
  const [newPartyType, setNewPartyType] = useState<'customer' | 'supplier'>('customer');
  const [newPartyPhone, setNewPartyPhone] = useState('');

  // Settlement state
  const [settleDirection, setSettleDirection] = useState<'receive' | 'pay'>('receive');
  const [settleChannel, setSettleChannel] = useState<'cash' | 'bank'>('bank');
  const [settleAmountRial, setSettleAmountRial] = useState<number | null>(null);
  const [settleNotes, setSettleNotes] = useState('');

  // Product state
  const [prodName, setProdName] = useState('');
  const [prodSku, setProdSku] = useState('');
  const [prodUnit, setProdUnit] = useState('عدد');
  // A new item starts with no figures: a price, a cost or an opening stock is whatever the person types.
  const [prodPriceRial, setProdPriceRial] = useState<number | null>(null);
  const [prodCostRial, setProdCostRial] = useState<number | null>(null);
  const [prodStock, setProdStock] = useState<number | null>(null);
  const [prodMinStock, setProdMinStock] = useState<number | null>(null);

  const [error, setError] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);

  const partiesRef = useRef(parties);
  partiesRef.current = parties;
  const prefillCheckRef = useRef(prefillCheck);
  prefillCheckRef.current = prefillCheck;

  // Reset every form each time the modal opens (or is opened for another party): no drafts carry over.
  // Deliberately NOT dependent on `parties`/`partyId`, so a workspace refetch cannot undo the user's choices.
  useEffect(() => {
    if (!modalType) return;
    setError(null);
    setBusy(false);
    setSayadId('');
    setSerialNumber('');
    setBankName('');
    setCheckAmountRial(null);
    setCheckDueDays(null);
    setCheckDueDateIso('');
    setCheckComparedWithPhoto(false);
    setExpTitle('');
    setExpCategory('');
    setExpAmountRial(null);
    setExpSource('cash');
    setNewPartyName('');
    setNewPartyType('customer');
    setNewPartyPhone('');
    setSettleChannel('bank');
    setSettleAmountRial(null);
    setSettleNotes('');
    setProdName('');
    setProdSku('');
    setProdUnit('عدد');
    setProdPriceRial(null);
    setProdCostRial(null);
    setProdStock(null);
    setProdMinStock(null);
    const known = partiesRef.current;
    const targetParty = initialPartyId ? known.find((p) => p.id === initialPartyId) : undefined;
    // Nobody is picked for the person: a party that was never chosen is money on the wrong account.
    setPartyId(initialPartyId || '');
    setSettleDirection(targetParty?.type === 'supplier' ? 'pay' : 'receive');
    setChequeDirection(targetParty?.type === 'supplier' && !prefillCheckRef.current ? 'payable' : 'receivable');
  }, [modalType, initialPartyId]);

  useEffect(() => {
    if (modalType === 'check' && prefillCheck) {
      setPartyId(prefillCheck.partyId || '');
      if (prefillCheck.sayadId) setSayadId(prefillCheck.sayadId);
      if (prefillCheck.serialNumber) setSerialNumber(prefillCheck.serialNumber);
      if (prefillCheck.bankName) setBankName(prefillCheck.bankName);
      // What the photo did not give stays empty: no stand-in amount, no stand-in date.
      setCheckAmountRial(prefillCheck.amountRial && prefillCheck.amountRial > 0 ? prefillCheck.amountRial : null);
      setCheckDueDateIso(prefillCheck.dueDateIso || '');
      setCheckComparedWithPhoto(false);
    }
  }, [modalType, prefillCheck]);

  useEffect(() => {
    if (modalType === 'expense' && prefillExpense) {
      setExpTitle(prefillExpense.title.slice(0, 120));
      const readRial = prefillExpense.amountRial;
      setExpAmountRial(Number.isSafeInteger(readRial) && readRial > 0 ? readRial : null);
      setExpSource(prefillExpense.paymentSource);
    }
  }, [modalType, prefillExpense]);

  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({
    open: modalType !== null, panelRef, onClose, busy, reading: modalType === 'help',
  });

  // Customers come first, suppliers after; nobody is left out.
  const partyOptions = useMemo<SelectOption[]>(
    () =>
      [...parties]
        .sort((x, y) => Number(x.type === 'supplier') - Number(y.type === 'supplier'))
        .map((p) => ({
          id: p.id,
          name: p.name,
          hint: p.phone ? toPersianDigits(p.phone) : undefined,
          group: p.type === 'supplier' ? 'تأمین‌کنندگان' : 'مشتریان',
        })),
    [parties]
  );

  const reducedMotion = useReducedMotion();
  const modalSurface = materialise(reducedMotion);

  if (!modalType) return null;

  const chequePartyLabel = chequeDirection === 'payable' ? 'گیرنده چک' : 'صادرکننده چک (مشتری)';
  const chequeParty = modalType === 'check' ? parties.find((p) => p.id === partyId) : undefined;
  // Parts of a photographed cheque that were read with doubt and still stand as they were read.
  const doubtfulChequeParts: string[] = [];
  if (modalType === 'check' && prefillCheck) {
    const doubt = (confidence: number | undefined) => (confidence ?? 0) < PHOTO_CONFIDENCE_FLOOR;
    if (prefillCheck.partyId && partyId === prefillCheck.partyId && doubt(prefillCheck.partyConfidence)) {
      doubtfulChequeParts.push('صادرکننده');
    }
    if (prefillCheck.sayadId && sayadId === prefillCheck.sayadId && doubt(prefillCheck.sayadConfidence)) {
      doubtfulChequeParts.push('شناسه صیاد');
    }
    if (
      prefillCheck.amountRial &&
      prefillCheck.amountRial > 0 &&
      checkAmountRial === prefillCheck.amountRial &&
      doubt(prefillCheck.amountConfidence)
    ) {
      doubtfulChequeParts.push('مبلغ');
    }
    if (prefillCheck.dueDateIso && checkDueDateIso === prefillCheck.dueDateIso && doubt(prefillCheck.dateConfidence)) {
      doubtfulChequeParts.push('تاریخ سررسید');
    }
  }
  const missingChequeParts = (prefillCheck?.missingFields ?? [])
    .map((key) => MISSING_CHEQUE_FIELD_FA[key])
    .filter(Boolean);

  const errorBox = error && (
    <div role="alert" className="mb-3 p-3 rounded-xl bg-red-500/10 text-[var(--status-danger)] text-xs flex items-center gap-2">
      <AlertCircle className="w-4 h-4 shrink-0" />
      <span>{error}</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1, transition: { duration: 0.18 } }}
        onClick={requestClose}
        className="scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs"
      />
      <motion.div
        ref={panelRef}
        {...dialogProps}
        aria-labelledby="quick-title"
        initial={modalSurface.initial}
        animate={modalSurface.animate}
        style={{ transformOrigin: '50% 100%', boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="relative w-full max-w-lg frosted-surface border border-[var(--border-hairline)] sm:rounded-3xl rounded-t-3xl p-5 z-10 max-h-[88vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-[var(--border-hairline)]">
          <h2 id="quick-title" className="text-lg font-bold">
            {modalType === 'check' && (prefillCheck ? 'تأیید چک استخراج‌شده از عکس' : 'ثبت چک صیادی')}
            {modalType === 'expense' && (prefillExpense ? 'تأیید هزینهٔ خوانده‌شده از دستور' : 'ثبت هزینه جدید')}
            {modalType === 'party' && 'افزودن مشتری / تأمین‌کننده'}
            {modalType === 'settlement' && 'ثبت دریافت یا پرداخت وجه (تسویه)'}
            {modalType === 'product' && 'تعریف کالای جدید در انبار'}
            {modalType === 'help' && 'راهنمای بریس (Beris) و میانبرها'}
          </h2>
          <button type="button" onClick={requestClose} aria-label="بستن" className="w-9 h-9 rounded-full flex items-center justify-center cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        {errorBox}

        {modalType === 'check' && (
          <div className="space-y-3">
            {prefillCheck && (
              <div className="p-3 rounded-xl bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-xs space-y-1">
                <div className="font-semibold">
                  مشخصات این چک از تصویر استخراج شد — لطفاً پیش از ثبت قطعی بررسی و تأیید کنید:
                </div>
                <div className="text-[12px] opacity-90 tabular-nums">
                  اطمینان مبلغ: {toPersianDigits(Math.round((prefillCheck.amountConfidence ?? 0.7) * 100))}٪ · اطمینان صیاد:{' '}
                  {toPersianDigits(Math.round((prefillCheck.sayadConfidence ?? 0.7) * 100))}٪
                </div>
                {missingChequeParts.length > 0 && (
                  <div className="text-[12px]">روی عکس خوانده نشد و باید خودتان وارد کنید: {missingChequeParts.join('، ')}.</div>
                )}
              </div>
            )}
            <fieldset className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-sm">
              <legend className="text-xs text-[var(--text-secondary)] mb-1">این چک دریافتی است یا پرداختی؟</legend>
              {(
                [
                  ['receivable', 'دریافتی (چکی که دریافت کرده‌ایم)'],
                  ['payable', 'پرداختی (چک خودمان)'],
                ] as const
              ).map(([direction, label]) => (
                <label key={direction} className="flex items-center gap-2 min-h-[40px] px-3 rounded-xl border border-[var(--border-hairline)] has-checked:border-[var(--brand-primary)] cursor-pointer">
                  <input
                    type="radio"
                    name="cheque-direction"
                    checked={chequeDirection === direction}
                    onChange={() => {
                      setChequeDirection(direction);
                      // The name read from a photo is the person who wrote the cheque, never the one who takes ours.
                      const known = direction === 'payable' && prefillCheck ? '' : initialPartyId;
                      setPartyId(known || (direction === 'payable' || prefillCheck ? '' : parties[0]?.id) || '');
                    }}
                  />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>
            <div>
              <label htmlFor="quick-partyId" className="text-xs text-[var(--text-secondary)]">{chequePartyLabel}</label>
              <SearchSelect
                id="quick-partyId" ariaLabel={chequePartyLabel} options={partyOptions} value={partyId} onChange={setPartyId}
                placeholder={`${chequeDirection === 'payable' ? 'گیرنده' : 'صادرکننده'} را انتخاب کنید…`}
              />
              {chequeParty && (
                <p className="mt-1 text-[12px] text-[var(--text-secondary)]">
                  {chequeDirection === 'payable'
                    ? `با ثبت این چک، مبلغ آن از بدهی شما به «${chequeParty.name}» کم می‌شود.`
                    : `با ثبت این چک، مبلغ آن از بدهی «${chequeParty.name}» به شما کم می‌شود.`}
                </p>
              )}
              {prefillCheck && !partyId && chequeDirection === 'receivable' && (
                <p role="status" className="mt-1 text-[12px] text-[var(--status-warning)]">
                  «{prefillCheck.partyName || 'نام روی چک'}» در طرف‌حساب‌های شما پیدا نشد؛ صادرکننده را خودتان انتخاب کنید.
                </p>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="quick-sayadId" className="text-xs text-[var(--text-secondary)]">شناسه صیاد (۱۶ رقم)</label>
                <input
                  id="quick-sayadId"
                  type="text"
                  maxLength={16}
                  value={sayadId}
                  onChange={(e) => setSayadId(e.target.value)}
                  placeholder="4059123456789012"
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="quick-serialNumber" className="text-xs text-[var(--text-secondary)]">شماره سریال چک</label>
                <input
                  id="quick-serialNumber"
                  type="text"
                  value={serialNumber}
                  onChange={(e) => setSerialNumber(e.target.value)}
                  placeholder="۸۷۶۵۴۳"
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="quick-bankName" className="text-xs text-[var(--text-secondary)]">نام بانک</label>
                <input
                  id="quick-bankName"
                  type="text"
                  aria-label="نام بانک"
                  value={bankName}
                  onChange={(e) => setBankName(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
              </div>
              <MoneyInput label="مبلغ" valueRial={checkAmountRial} onChange={setCheckAmountRial} />
            </div>
            {prefillCheck ? (
              <div>
                <label className="text-xs text-[var(--text-secondary)]">
                  تاریخ سررسید چک{checkDueDateIso ? '' : ' (خوانده نشد)'}
                </label>
                <DateInput
                  ariaLabel="تاریخ سررسید چک"
                  value={checkDueDateIso}
                  onChange={setCheckDueDateIso}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
                {checkDueDateIso && checkDueDateIso < today && (
                  <p role="status" className="mt-1 text-[12px] text-[var(--status-warning)]">
                    سررسید این چک گذشته است؛ همان تاریخ روی چک ثبت می‌شود.
                  </p>
                )}
              </div>
            ) : (
              <QuantityInput label="تعداد روز تا سررسید" value={checkDueDays} onChange={setCheckDueDays} />
            )}
            {doubtfulChequeParts.length > 0 && (
              <div className="p-3 rounded-xl border border-[var(--status-warning)] bg-[var(--brand-gold-soft)]/50 text-xs space-y-2">
                <div>با اطمینان کم خوانده شده: {doubtfulChequeParts.join('، ')}. اگر با چک یکی نیست اصلاح کنید.</div>
                <label className="flex items-center gap-2 min-h-[28px] text-[var(--text-primary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checkComparedWithPhoto}
                    onChange={(e) => setCheckComparedWithPhoto(e.target.checked)}
                  />
                  <span>با عکس چک مقایسه کردم و درست است</span>
                </label>
              </div>
            )}

            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setError(null);
                if (goToUnreadNumber(panelRef.current)) return;
                const sCheck = validateSayadId(sayadId);
                if (!sCheck.valid) {
                  setError(sCheck.message ?? 'شناسه صیاد نامعتبر است.');
                  return;
                }
                if (!serialNumber.trim()) {
                  setError('شماره سریال چک را وارد کنید.');
                  return;
                }
                if (!bankName.trim()) {
                  setError('نام بانک را وارد کنید.');
                  return;
                }
                if (!partyId) {
                  setError(chequeDirection === 'payable' ? 'گیرنده چک را انتخاب کنید.' : 'صادرکننده چک را انتخاب کنید.');
                  return;
                }
                if (!checkAmountRial) {
                  setError('مبلغ چک را وارد کنید.');
                  return;
                }
                if (prefillCheck && !checkDueDateIso) {
                  setError('تاریخ سررسید چک خوانده نشد؛ آن را از روی چک وارد کنید.');
                  return;
                }
                if (!prefillCheck && checkDueDays === null) {
                  setError('روز تا سررسید را بنویسید.');
                  return;
                }
                if (doubtfulChequeParts.length > 0 && !checkComparedWithPhoto) {
                  setError(`${doubtfulChequeParts.join('، ')} با اطمینان کم خوانده شده است. آن را با عکس چک مقایسه کنید و تیک «مقایسه کردم» را بزنید.`);
                  return;
                }
                setBusy(true);
                try {
                  await onSubmitCheck({
                    direction: chequeDirection,
                    partyId,
                    sayadId: sCheck.normalized,
                    serialNumber: serialNumber.trim(),
                    bankName: bankName.trim(),
                    amountRial: checkAmountRial,
                    issueDateIso: today,
                    dueDateIso: prefillCheck ? checkDueDateIso : addDaysIso(today, checkDueDays ?? 0),
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {busy ? 'در حال ثبت...' : 'تأیید و ثبت چک'}
            </button>
          </div>
        )}

        {modalType === 'expense' && (
          <div className="space-y-3">
            {prefillExpense && (
              <div className="p-3 rounded-xl bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] text-xs font-semibold leading-relaxed">
                این هزینه از دستور شما خوانده شد و هنوز ثبت نشده است. شرح، مبلغ و محل پرداخت را بررسی کنید و بعد ثبت کنید.
              </div>
            )}
            <div>
              <label htmlFor="quick-expTitle" className="text-xs text-[var(--text-secondary)]">شرح هزینه</label>
              <input
                id="quick-expTitle"
                type="text"
                aria-label="شرح هزینه"
                value={expTitle}
                onChange={(e) => setExpTitle(e.target.value)}
                placeholder="مثلاً کرایه بار، قبض برق، بسته‌بندی"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              />
            </div>
            <label className="block text-xs text-[var(--text-secondary)]">
              دسته‌بندی (اختیاری)
              <input
                type="text"
                list="expense-categories"
                value={expCategory}
                maxLength={60}
                onChange={(e) => setExpCategory(e.target.value)}
                placeholder="انتخاب کنید یا بنویسید"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
              />
              <datalist id="expense-categories">
                {EXPENSE_CATEGORIES.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
            </label>
            <div className="grid grid-cols-2 gap-3">
              <MoneyInput label="مبلغ" valueRial={expAmountRial} onChange={setExpAmountRial} />
              <div>
                <label htmlFor="quick-expSource" className="text-xs text-[var(--text-secondary)]">پرداخت از</label>
                <select
                  id="quick-expSource"
                  value={expSource}
                  onChange={(e) => setExpSource(e.target.value as 'cash' | 'bank')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="cash">صندوق (نقد)</option>
                  <option value="bank">حساب بانکی</option>
                </select>
              </div>
            </div>
            <button
              type="button"
              disabled={busy || !expTitle.trim() || !expAmountRial}
              onClick={async () => {
                setError(null);
                setBusy(true);
                try {
                  await onSubmitExpense({
                    title: expTitle.trim(),
                    category: expCategory.trim() || undefined,
                    amountRial: expAmountRial,
                    paymentSource: expSource,
                    dateIso: today,
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              تأیید و ثبت هزینه
            </button>
          </div>
        )}

        {modalType === 'party' && (
          <div className="space-y-3">
            <div>
              <label htmlFor="quick-newPartyName" className="text-xs text-[var(--text-secondary)]">نام کامل یا عنوان فروشگاه</label>
              <input
                id="quick-newPartyName"
                type="text"
                value={newPartyName}
                onChange={(e) => setNewPartyName(e.target.value)}
                placeholder="مثلاً آقای احمدی (پخش شرق)"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="quick-newPartyType" className="text-xs text-[var(--text-secondary)]">نوع طرف‌حساب</label>
                <select
                  id="quick-newPartyType"
                  value={newPartyType}
                  onChange={(e) => setNewPartyType(e.target.value as 'customer' | 'supplier')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="customer">مشتری</option>
                  <option value="supplier">تأمین‌کننده</option>
                </select>
              </div>
              <div>
                <label htmlFor="quick-newPartyPhone" className="text-xs text-[var(--text-secondary)]">شماره تماس</label>
                <input
                  id="quick-newPartyPhone"
                  type="text"
                  value={newPartyPhone}
                  onChange={(e) => setNewPartyPhone(e.target.value)}
                  placeholder="0912..."
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>
            <button
              type="button"
              disabled={busy || newPartyName.trim().length < 2}
              onClick={async () => {
                setBusy(true);
                try {
                  await onSubmitParty({
                    name: newPartyName.trim(),
                    type: newPartyType,
                    phone: newPartyPhone.trim(),
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              ذخیره طرف‌حساب
            </button>
          </div>
        )}

        {modalType === 'settlement' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="quick-partyId" className="text-xs text-[var(--text-secondary)]">طرف‌حساب</label>
                <SearchSelect
                  id="quick-partyId" ariaLabel="طرف‌حساب" options={partyOptions} value={partyId} placeholder="انتخاب کنید…"
                  onChange={(id) => {
                    setPartyId(id);
                    const type = parties.find((p) => p.id === id)?.type;
                    if (type === 'supplier' || type === 'customer') setSettleDirection(type === 'supplier' ? 'pay' : 'receive');
                  }}
                />
              </div>
              <div>
                <label htmlFor="quick-settleDirection" className="text-xs text-[var(--text-secondary)]">نوع تراکنش</label>
                <select
                  id="quick-settleDirection"
                  aria-label="نوع تراکنش"
                  value={settleDirection}
                  onChange={(e) => setSettleDirection(e.target.value as 'receive' | 'pay')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="receive">دریافت وجه از مشتری (کاهش بدهی)</option>
                  <option value="pay">پرداخت وجه به تأمین‌کننده</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <MoneyInput label="مبلغ" valueRial={settleAmountRial} onChange={setSettleAmountRial} />
              <div>
                <label htmlFor="quick-settleChannel" className="text-xs text-[var(--text-secondary)]">حساب دریافت / پرداخت</label>
                <select
                  id="quick-settleChannel"
                  value={settleChannel}
                  onChange={(e) => setSettleChannel(e.target.value as 'cash' | 'bank')}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                >
                  <option value="bank">حساب بانکی / کارت‌خوان</option>
                  <option value="cash">صندوق (نقد)</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="quick-settleNotes" className="text-xs text-[var(--text-secondary)]">توضیح (اختیاری)</label>
              <input
                id="quick-settleNotes"
                type="text"
                value={settleNotes}
                onChange={(e) => setSettleNotes(e.target.value)}
                placeholder="مثلاً واریز کارت به کارت بابت تسویه فاکتور"
                className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
              />
            </div>

            <button
              type="button"
              disabled={busy || !partyId || !settleAmountRial || !onSubmitSettlement}
              onClick={async () => {
                if (!onSubmitSettlement) return;
                setError(null);
                setBusy(true);
                try {
                  await onSubmitSettlement({
                    partyId,
                    direction: settleDirection,
                    channel: settleChannel,
                    amountRial: settleAmountRial,
                    dateIso: today,
                    notes: settleNotes.trim(),
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {busy ? 'در حال ثبت...' : 'تأیید و صدور سند تسویه'}
            </button>
          </div>
        )}

        {modalType === 'product' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="quick-prodName" className="text-xs text-[var(--text-secondary)]">نام کالا</label>
                <input
                  id="quick-prodName"
                  type="text"
                  value={prodName}
                  onChange={(e) => setProdName(e.target.value)}
                  placeholder="نام کالا، همان‌طور که روی فاکتور می‌آید"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
              </div>
              <div>
                <label htmlFor="quick-prodSku" className="text-xs text-[var(--text-secondary)]">کد کالا / بارکد (اختیاری)</label>
                <input
                  id="quick-prodSku"
                  type="text"
                  value={prodSku}
                  onChange={(e) => setProdSku(e.target.value)}
                  placeholder="مثلاً D-106"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div>
                <label htmlFor="quick-prodUnit" className="text-xs text-[var(--text-secondary)]">واحد</label>
                <input
                  id="quick-prodUnit"
                  type="text"
                  value={prodUnit}
                  onChange={(e) => setProdUnit(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
                />
              </div>
              <MoneyInput label="فی فروش" valueRial={prodPriceRial} onChange={setProdPriceRial} />
              <MoneyInput label="فی خرید" valueRial={prodCostRial} onChange={setProdCostRial} />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <QuantityInput label="موجودی اولیه" value={prodStock} onChange={setProdStock} />
              <QuantityInput label="حداقل هشدار کسری" value={prodMinStock} onChange={setProdMinStock} />
            </div>

            <button
              type="button"
              disabled={busy || prodName.trim().length < 2 || !onSubmitProduct}
              onClick={async () => {
                if (!onSubmitProduct) return;
                setError(null);
                setBusy(true);
                try {
                  await onSubmitProduct({
                    name: prodName.trim(),
                    sku: prodSku.trim(),
                    unit: prodUnit.trim() || 'عدد',
                    unitPriceRial: prodPriceRial ?? 0,
                    costPriceRial: prodCostRial ?? 0,
                    stockQty: prodStock ?? 0,
                    minStockThreshold: prodMinStock ?? 0,
                  });
                  onClose();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'خطا');
                } finally {
                  setBusy(false);
                }
              }}
              className="w-full min-h-[44px] rounded-full bg-[var(--brand-primary)] text-white text-sm font-semibold cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
            >
              {busy ? 'در حال ثبت...' : 'افزودن کالا به انبار'}
            </button>
          </div>
        )}

        {modalType === 'help' && (
          <div className="space-y-4 text-sm leading-relaxed text-[var(--text-secondary)]">
            <div className="p-3.5 rounded-2xl bg-[var(--brand-primary-soft)]/60 border border-[var(--brand-primary)]/15 text-[var(--text-primary)] space-y-1">
              <div className="font-bold text-sm text-[var(--brand-primary)]">
                بریس (Beris) · دستیار هوشمند کسب‌وکار شما
              </div>
              <p className="text-xs leading-6">
                شما داده وارد نمی‌کنید؛ عکس یا جمله‌تان را به «دستیار» می‌دهید، پیش‌نویس آماده می‌شود و با یک «تأیید و ثبت» همه‌چیز در حسابداری و انبار می‌نشیند.
              </p>
            </div>

            <div className="space-y-2.5 text-xs">
              <div className="flex items-start gap-2.5 text-[var(--text-primary)]">
                <CheckCircle2 className="w-4 h-4 text-[var(--status-success)] mt-0.5 shrink-0" />
                <span>
                  <strong>موتور حسابداری قطعی:</strong> دستیار هوشمند هرگز عدد، جمع کل یا مانده حساب را محاسبه نمی‌کند؛ همه ارقام با عدد صحیح ریال در موتور حسابداری محاسبه می‌شوند.
                </span>
              </div>
              <div className="flex items-start gap-2.5 text-[var(--text-primary)]">
                <CreditCard className="w-4 h-4 text-[var(--brand-primary)] mt-0.5 shrink-0" />
                <span>
                  <strong>مثال‌های فرمان سریع یا صوتی:</strong> «به کلینیک پارسیان ۱۰ جعبه دستکش لاتکس نسیه یک‌ماهه بفروش»، «کرایه پیک ۲۵۰ هزار تومان»، «مانده حساب آقای رضایی چقدره؟».
                </span>
              </div>
              <div className="flex items-start gap-2.5 text-[var(--text-primary)]">
                <Info className="w-4 h-4 text-[var(--brand-gold)] mt-0.5 shrink-0" />
                <span>
                  <strong>شفافیت و برگردان:</strong> کنار هر عدد دکمه «منبع» فرمول و اسناد پشت آن را نشان می‌دهد و هر سند قطعی با یک کلیک «برگردان» (سند معکوس حسابداری) برمی‌گردد.
                </span>
              </div>
            </div>

            <div className="p-3.5 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-2 text-xs">
              <div className="font-bold text-[var(--text-primary)]">میانبرهای صفحه کلید و حرکت سریع</div>
              <div className="flex items-center justify-between">
                <span>جست‌وجوی سریع و دستور همه‌جانبه</span>
                <kbd className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-primary)]">
                  Ctrl + K
                </kbd>
              </div>
              <div className="flex items-center justify-between">
                <span>بستن پنجره یا منوی باز</span>
                <kbd className="px-2 py-0.5 rounded-md bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-mono text-[12px] text-[var(--text-primary)]">
                  Esc
                </kbd>
              </div>
            </div>

            {onRestartOnboarding && (
              <div className="pt-2 border-t border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs">می‌خواهید فایل اکسل یا عکس فاکتورهای قبلی را وارد کنید؟</span>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onRestartOnboarding();
                  }}
                  className="min-h-[40px] px-4 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs font-semibold cursor-pointer"
                >
                  شروع دوباره‌ی راه‌اندازی
                </button>
              </div>
            )}
          </div>
        )}
      </motion.div>
      {leaveQuestion}
    </div>
  );
}
