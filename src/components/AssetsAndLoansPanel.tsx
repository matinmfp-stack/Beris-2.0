import { useState } from 'react';
import { Building2, Landmark } from 'lucide-react';
import { jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman, parseTomanToRial } from '../engine/money.ts';
import { parsePersianInteger, toPersianDigits } from '../engine/persian.ts';
import type { LoanObligation } from '../engine/types.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { amountProblem, fieldClass, Labeled, LabeledForm, optionalRial, quietButton } from './LabeledForm.tsx';
import { ConfirmAction } from './os/ConfirmAction.tsx';
import { PagedItems } from './os/ListPager.tsx';

const NotOnBooks = () => (
  <span className="inline-block px-2 py-0.5 rounded-full bg-[var(--bg-surface-muted)] text-[12px] font-medium text-[var(--status-warning)]">
    در دفتر ثبت نشده
  </span>
);

interface AssetsAndLoansPanelProps {
  workspace: WorkspaceSnapshot;
  busy: boolean;
  /** Sends one request; false when it was refused (the reason has been said already). */
  onSave: (action: string, url: string, body: unknown, failMessage: string, doneMessage: string) => Promise<boolean>;
}

const EMPTY_ASSET = { name: '', category: 'تجهیزات فروشگاهی', dateIso: '', cost: '', life: '', salvage: '', source: '', supplierId: '' };
const EMPTY_LOAN = { lender: '', principal: '', installment: '', remaining: '', nextDue: '', source: '', balance: '', receivedIso: '' };

/** Fixed assets and loans. Saving one also posts its journal entry; rows from before that say so and wait for the person. */
export function AssetsAndLoansPanel({ workspace, busy, onSave }: AssetsAndLoansPanelProps) {
  const [asset, setAsset] = useState({ ...EMPTY_ASSET, dateIso: todayIsoDate() });
  const [loan, setLoan] = useState({ ...EMPTY_LOAN, receivedIso: todayIsoDate() });
  const [openLoanId, setOpenLoanId] = useState<string | null>(null);
  const suppliers = workspace.parties.filter((p) => p.type !== 'customer');
  const editAsset = (patch: Partial<typeof asset>) => setAsset((prev) => ({ ...prev, ...patch }));
  const editLoan = (patch: Partial<typeof loan>) => setLoan((prev) => ({ ...prev, ...patch }));

  const saveAsset = () => {
    const costRial = parseTomanToRial(asset.cost);
    const salvageRial = optionalRial(asset.salvage);
    const life = parsePersianInteger(asset.life);
    if (asset.name.trim().length < 2) return 'نام دارایی را وارد کنید.';
    if (!costRial) return amountProblem('بهای خرید');
    if (!life || life < 1) return 'عمر مفید را به ماه وارد کنید، مثلاً ۶۰.';
    if (salvageRial === null) return amountProblem('ارزش اسقاط');
    if (!asset.source) return 'مشخص کنید پول دارایی از کجا پرداخت شده است.';
    if (asset.source === 'supplier' && !asset.supplierId) return 'فروشندهٔ دارایی را انتخاب کنید.';
    return onSave(
      'asset',
      '/api/assets',
      {
        name: asset.name.trim(),
        category: asset.category.trim(),
        purchaseDateIso: asset.dateIso || undefined,
        purchaseCostRial: costRial,
        usefulLifeMonths: life,
        salvageValueRial: salvageRial,
        paymentSource: asset.source,
        supplierPartyId: asset.source === 'supplier' ? asset.supplierId : undefined,
      },
      'خطا در ثبت دارایی',
      'دارایی ثابت و سند حسابداری آن ثبت شد ✓'
    ).then((saved) => {
      if (saved) setAsset({ ...EMPTY_ASSET, dateIso: todayIsoDate() });
    });
  };

  const saveLoan = () => {
    const principalRial = parseTomanToRial(loan.principal);
    const installmentRial = parseTomanToRial(loan.installment);
    const remaining = parsePersianInteger(loan.remaining);
    const balanceRial = parseTomanToRial(loan.balance);
    if (loan.lender.trim().length < 2) return 'نام بانک یا وام‌دهنده را وارد کنید.';
    if (!principalRial) return amountProblem('اصل وام');
    if (!installmentRial) return amountProblem('مبلغ هر قسط');
    if (!remaining || remaining < 1) return 'تعداد اقساط باقی‌مانده را وارد کنید.';
    if (!loan.nextDue) return 'سررسید قسط بعدی را انتخاب کنید.';
    if (!loan.source) return 'مشخص کنید پول وام کجا آمده است.';
    if (loan.source === 'existing' && !balanceRial) return amountProblem('ماندهٔ اصل وام');
    return onSave(
      'loan',
      '/api/loans',
      {
        lenderName: loan.lender.trim(),
        principalRial,
        monthlyInstallmentRial: installmentRial,
        remainingInstallments: remaining,
        nextDueDateIso: loan.nextDue,
        source: loan.source,
        ...(loan.source === 'existing' ? { balanceRial } : { receivedDateIso: loan.receivedIso || undefined }),
      },
      'خطا در ثبت وام',
      'وام و سند حسابداری آن ثبت شد ✓'
    ).then((saved) => {
      if (saved) setLoan({ ...EMPTY_LOAN, receivedIso: todayIsoDate() });
    });
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-start">
      <div className="space-y-4">
        <LabeledForm name="ثبت دارایی ثابت" submitLabel="ثبت دارایی ثابت" busy={busy} onSubmit={saveAsset} className="soft-card p-5 space-y-3">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Building2 className="w-4 h-4 text-[var(--brand-primary)]" />
            <span>ثبت دارایی ثابت</span>
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <Labeled label="نام دارایی">
              <input type="text" value={asset.name} onChange={(e) => editAsset({ name: e.target.value })} placeholder="مثلاً یخچال صنعتی" className={fieldClass} />
            </Labeled>
            <Labeled label="دسته‌بندی">
              <input type="text" value={asset.category} onChange={(e) => editAsset({ category: e.target.value })} className={fieldClass} />
            </Labeled>
            <Labeled label="بهای خرید (تومان)">
              <input type="text" inputMode="numeric" value={asset.cost} onChange={(e) => editAsset({ cost: e.target.value })} className={`${fieldClass} tabular-nums`} />
            </Labeled>
            <Labeled label="پرداخت از">
              <select value={asset.source} onChange={(e) => editAsset({ source: e.target.value })} className={fieldClass}>
                <option value="">انتخاب کنید</option>
                <option value="cash">صندوق</option>
                <option value="bank">حساب بانکی</option>
                <option value="supplier">نسیه از فروشنده</option>
                <option value="owned">از پیش داشتم</option>
              </select>
            </Labeled>
            {asset.source === 'supplier' && (
              <Labeled label="فروشنده" hint={suppliers.length === 0 ? 'اول فروشنده را در طرف‌حساب‌ها ثبت کنید.' : undefined}>
                <select value={asset.supplierId} onChange={(e) => editAsset({ supplierId: e.target.value })} className={fieldClass}>
                  <option value="">انتخاب کنید</option>
                  {suppliers.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </Labeled>
            )}
            <Labeled label="تاریخ خرید" hint={asset.dateIso ? jalaliDateLabel(asset.dateIso) : undefined}>
              <input type="date" max={todayIsoDate()} value={asset.dateIso} onChange={(e) => editAsset({ dateIso: e.target.value })} className={fieldClass} />
            </Labeled>
            <Labeled label="عمر مفید (ماه)">
              <input type="text" inputMode="numeric" value={asset.life} onChange={(e) => editAsset({ life: e.target.value })} placeholder="مثلاً ۶۰" className={`${fieldClass} tabular-nums`} />
            </Labeled>
            <Labeled label="ارزش اسقاط (تومان، اختیاری)">
              <input type="text" inputMode="numeric" value={asset.salvage} onChange={(e) => editAsset({ salvage: e.target.value })} className={`${fieldClass} tabular-nums`} />
            </Labeled>
          </div>
        </LabeledForm>

        <div className="soft-card divide-y divide-[var(--border-hairline)]">
          {workspace.fixedAssets.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--text-secondary)]">دارایی ثابتی ثبت نشده است.</div>
          ) : (
            <PagedItems items={workspace.fixedAssets} pagerClassName="px-4 pb-3">{(a) => {
              const monthlyDep = Math.round((a.purchaseCostRial - a.salvageValueRial) / Math.max(1, a.usefulLifeMonths));
              return (
                <div key={a.id} className="px-4 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-sm">{a.name} ({a.assetCode})</div>
                      <div className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                        {a.category} · خرید {jalaliDateLabel(a.purchaseDateIso)} · عمر {toPersianDigits(a.usefulLifeMonths)} ماه
                      </div>
                    </div>
                    <div className="text-left tabular-nums">
                      <div className="font-bold text-sm">{formatToman(a.purchaseCostRial)}</div>
                      <div className="text-[12px] text-[var(--text-secondary)]">استهلاک ماهانه (برآورد): {formatToman(monthlyDep)}</div>
                    </div>
                  </div>
                  {a.inLedger === false && (
                    <div className="flex flex-wrap items-center gap-2">
                      <NotOnBooks />
                      <ConfirmAction
                        className={quietButton}
                        disabled={busy}
                        question={`${formatToman(a.purchaseCostRial)} به تاریخ امروز به‌عنوان دارایی ثابتی که از پیش داشته‌اید ثبت شود؟`}
                        confirmLabel="بله، ثبت شود"
                        onConfirm={async () => {
                          await onSave(`asset-opening:${a.id}`, `/api/assets/${a.id}/opening-entry`, {}, 'خطا در ثبت دارایی در دفتر', 'دارایی در دفتر ثبت شد ✓');
                        }}
                      >
                        ثبت «{a.name}» در دفتر
                      </ConfirmAction>
                    </div>
                  )}
                </div>
              );
            }}</PagedItems>
          )}
        </div>
      </div>

      <div className="space-y-4">
        <LabeledForm name="ثبت وام" submitLabel="ثبت وام" busy={busy} onSubmit={saveLoan} className="soft-card p-5 space-y-3">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Landmark className="w-4 h-4 text-[var(--brand-gold)]" />
            <span>ثبت وام و اقساط</span>
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <Labeled label="نام بانک یا وام‌دهنده">
              <input type="text" value={loan.lender} onChange={(e) => editLoan({ lender: e.target.value })} className={fieldClass} />
            </Labeled>
            <Labeled label="اصل وام (تومان)">
              <input type="text" inputMode="numeric" value={loan.principal} onChange={(e) => editLoan({ principal: e.target.value })} className={`${fieldClass} tabular-nums`} />
            </Labeled>
            <Labeled label="پول وام">
              <select value={loan.source} onChange={(e) => editLoan({ source: e.target.value })} className={fieldClass}>
                <option value="">انتخاب کنید</option>
                <option value="bank">به حساب بانکی آمد</option>
                <option value="cash">به صندوق آمد</option>
                <option value="existing">این وام را پیش‌تر گرفته‌ام</option>
              </select>
            </Labeled>
            {loan.source === 'existing' ? (
              <Labeled label="ماندهٔ اصل وام (تومان)" hint="آنچه امروز هنوز بدهکارید، بدون سود آینده">
                <input type="text" inputMode="numeric" value={loan.balance} onChange={(e) => editLoan({ balance: e.target.value })} className={`${fieldClass} tabular-nums`} />
              </Labeled>
            ) : (
              <Labeled label="تاریخ دریافت وام" hint={loan.receivedIso ? jalaliDateLabel(loan.receivedIso) : undefined}>
                <input type="date" max={todayIsoDate()} value={loan.receivedIso} onChange={(e) => editLoan({ receivedIso: e.target.value })} className={fieldClass} />
              </Labeled>
            )}
            <Labeled label="مبلغ هر قسط (تومان)">
              <input type="text" inputMode="numeric" value={loan.installment} onChange={(e) => editLoan({ installment: e.target.value })} className={`${fieldClass} tabular-nums`} />
            </Labeled>
            <Labeled label="تعداد اقساط باقی‌مانده">
              <input type="text" inputMode="numeric" value={loan.remaining} onChange={(e) => editLoan({ remaining: e.target.value })} className={`${fieldClass} tabular-nums`} />
            </Labeled>
            <Labeled label="سررسید قسط بعدی" hint={loan.nextDue ? jalaliDateLabel(loan.nextDue) : undefined}>
              <input type="date" value={loan.nextDue} onChange={(e) => editLoan({ nextDue: e.target.value })} className={fieldClass} />
            </Labeled>
          </div>
        </LabeledForm>

        <div className="soft-card divide-y divide-[var(--border-hairline)]">
          {workspace.loans.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--text-secondary)]">تسهیلات یا قسطی ثبت نشده است.</div>
          ) : (
            <PagedItems items={workspace.loans} pagerClassName="px-4 pb-3">{(l) => {
              const balanceRial = l.balanceRial ?? 0;
              return (
                <div key={l.id} className="px-4 py-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-sm">{l.lenderName}</div>
                      <div className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                        {l.inLedger && balanceRial === 0
                          ? 'تسویه شد'
                          : `${toPersianDigits(l.remainingInstallments)} قسط باقی‌مانده · سررسید بعدی ${jalaliDateLabel(l.nextDueDateIso)}`}
                      </div>
                    </div>
                    <div className="text-left tabular-nums">
                      <div className="font-bold text-sm text-[var(--status-danger)]">{formatToman(l.monthlyInstallmentRial)} / ماه</div>
                      {l.inLedger && (
                        <div className="text-[12px] text-[var(--text-secondary)]">ماندهٔ اصل: {formatToman(balanceRial)}</div>
                      )}
                    </div>
                  </div>
                  {openLoanId === l.id ? (
                    <LoanStepForm loan={l} busy={busy} onSave={onSave} onClose={() => setOpenLoanId(null)} />
                  ) : l.inLedger === false ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <NotOnBooks />
                      <button type="button" onClick={() => setOpenLoanId(l.id)} className={quietButton}>
                        ثبت وام «{l.lenderName}» در دفتر
                      </button>
                    </div>
                  ) : balanceRial > 0 ? (
                    <button type="button" onClick={() => setOpenLoanId(l.id)} className={quietButton}>
                      پرداخت قسط
                    </button>
                  ) : null}
                </div>
              );
            }}</PagedItems>
          )}
        </div>
      </div>
    </div>
  );
}

/** The next step of one loan: putting it on the books, or paying an instalment of one that is. */
function LoanStepForm({ loan, busy, onSave, onClose }: { loan: LoanObligation; busy: boolean; onSave: AssetsAndLoansPanelProps['onSave']; onClose: () => void }) {
  const [principal, setPrincipal] = useState('');
  const [interest, setInterest] = useState('');
  const [source, setSource] = useState('');
  const [dateIso, setDateIso] = useState(todayIsoDate());
  const principalRial = optionalRial(principal);
  const interestRial = optionalRial(interest);
  const boxClass = 'p-3 rounded-2xl bg-[var(--bg-surface-muted)] space-y-3 text-xs';
  const closeWhenSaved = (saved: boolean) => {
    if (saved) onClose();
  };

  if (!loan.inLedger) {
    return (
      <LabeledForm
        name={`ثبت ماندهٔ وام ${loan.lenderName}`}
        submitLabel="ثبت در دفتر"
        busy={busy}
        className={boxClass}
        onCancel={onClose}
        onSubmit={() =>
          principalRial
            ? onSave(`loan-opening:${loan.id}`, `/api/loans/${loan.id}/opening-entry`, { balanceRial: principalRial }, 'خطا در ثبت وام در دفتر', 'ماندهٔ وام در دفتر ثبت شد ✓').then(closeWhenSaved)
            : amountProblem('ماندهٔ اصل وام')
        }
      >
        <Labeled label="ماندهٔ اصل وام (تومان)" hint="آنچه امروز هنوز بدهکارید، بدون سود آینده؛ به تاریخ امروز و در برابر ماندهٔ افتتاحیه ثبت می‌شود.">
          <input type="text" inputMode="numeric" value={principal} onChange={(e) => setPrincipal(e.target.value)} className={`${fieldClass} tabular-nums`} />
        </Labeled>
      </LabeledForm>
    );
  }
  return (
    <LabeledForm
      name={`پرداخت قسط وام ${loan.lenderName}`}
      submitLabel="ثبت قسط"
      busy={busy}
      className={boxClass}
      onCancel={onClose}
      onSubmit={() => {
        if (principalRial === null) return amountProblem('سهم اصل وام');
        if (interestRial === null) return amountProblem('سود و کارمزد');
        if (principalRial + interestRial === 0) return 'سهم اصل وام یا سود و کارمزد این قسط را وارد کنید.';
        if (principalRial > (loan.balanceRial ?? 0)) return `سهم اصل از ماندهٔ وام (${formatToman(loan.balanceRial ?? 0)}) بیشتر است.`;
        if (!source) return 'مشخص کنید قسط از کجا پرداخت شده است.';
        return onSave(
          `loan-payment:${loan.id}`,
          `/api/loans/${loan.id}/payments`,
          { principalRial, interestRial, source, dateIso: dateIso || undefined, expectedBalanceRial: loan.balanceRial },
          'خطا در ثبت قسط',
          'قسط وام و سند حسابداری آن ثبت شد ✓'
        ).then(closeWhenSaved);
      }}
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        <Labeled label="سهم اصل وام (تومان)">
          <input type="text" inputMode="numeric" value={principal} onChange={(e) => setPrincipal(e.target.value)} className={`${fieldClass} tabular-nums`} />
        </Labeled>
        <Labeled label="سود و کارمزد (تومان)">
          <input type="text" inputMode="numeric" value={interest} onChange={(e) => setInterest(e.target.value)} className={`${fieldClass} tabular-nums`} />
        </Labeled>
        <Labeled label="پرداخت از">
          <select value={source} onChange={(e) => setSource(e.target.value)} className={fieldClass}>
            <option value="">انتخاب کنید</option>
            <option value="bank">حساب بانکی</option>
            <option value="cash">صندوق</option>
          </select>
        </Labeled>
        <Labeled label="تاریخ پرداخت" hint={dateIso ? jalaliDateLabel(dateIso) : undefined}>
          <input type="date" max={todayIsoDate()} value={dateIso} onChange={(e) => setDateIso(e.target.value)} className={fieldClass} />
        </Labeled>
      </div>
      <p className="text-[var(--text-secondary)] tabular-nums">
        جمع قسط: {principalRial === null || interestRial === null ? 'خوانا نیست' : formatToman(principalRial + interestRial)} · سهم اصل و سود هر قسط در برگهٔ اقساط بانک نوشته شده است.
      </p>
    </LabeledForm>
  );
}
