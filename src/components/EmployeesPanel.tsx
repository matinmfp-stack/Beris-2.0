import { useState } from 'react';
import { Plus } from 'lucide-react';
import { jalaliDateLabel, todayIsoDate } from '../engine/jalali.ts';
import { formatToman, parseTomanToRial, rialToToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import type { EmployeeRecord } from '../engine/types.ts';
import { useI18n } from '../i18n/index.tsx';
import { amountProblem, fieldClass, Labeled, LabeledForm, optionalRial, quietButton } from './LabeledForm.tsx';
import { ConfirmAction } from './os/ConfirmAction.tsx';
import { PagedItems } from './os/ListPager.tsx';

/** Who a payroll list is made for: people who work here and whose salary is known. */
export const isOnPayroll = (employee: EmployeeRecord) => employee.status === 'active' && employee.baseSalaryRial > 0;

interface EmployeesPanelProps {
  employees: EmployeeRecord[];
  busy: boolean;
  /** Sends one request; false when it was refused (the reason has been said already). */
  onSave: (action: string, url: string, body: unknown, failMessage: string, doneMessage: string) => Promise<boolean>;
}

/** Staff files: a form for a new colleague and the list, where each file is corrected, ended or taken up again. */
export function EmployeesPanel({ employees, busy, onSave }: EmployeesPanelProps) {
  const { t } = useI18n();
  const [openForm, setOpenForm] = useState<{ id: string; step: 'edit' | 'end' } | null>(null);
  const close = () => setOpenForm(null);
  const sorted = [...employees].sort((a, b) => Number(a.status === 'inactive') - Number(b.status === 'inactive'));

  return (
    <>
      <div className="lg:col-span-6 soft-card p-5 space-y-3">
        <h2 className="text-sm font-bold flex items-center gap-2">
          <Plus className="w-4 h-4 text-[var(--brand-primary)]" />
          <span>{t('ثبت همکار جدید', 'Add Team Member')}</span>
        </h2>
        <EmployeeForm
          name={t('ثبت همکار جدید', 'Add Team Member')}
          submitLabel={t('ثبت همکار', 'Save Employee')}
          busy={busy}
          onSubmit={(body) =>
            onSave('employee', '/api/hr/employees', body, t('خطا در ثبت همکار', 'Employee could not be saved'), t('پرونده همکار ثبت شد ✓', 'Employee added ✓'))
          }
        />
      </div>

      <div className="lg:col-span-6 soft-card divide-y divide-[var(--border-hairline)]">
        {sorted.length === 0 ? (
          <div className="p-6 text-center text-xs text-[var(--text-secondary)]">{t('هنوز همکاری ثبت نشده است.', 'No employees added yet.')}</div>
        ) : (
          <PagedItems items={sorted} pagerClassName="px-4 pb-3">{(emp) => (
            <div key={emp.id} className="px-4 py-3 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className={`font-semibold text-sm ${emp.status === 'inactive' ? 'text-[var(--text-secondary)]' : ''}`}>{emp.fullName}</div>
                  <div className="text-xs text-[var(--text-secondary)] mt-0.5 tabular-nums">
                    {emp.roleTitle} · {toPersianDigits(emp.phone || '—')}
                  </div>
                  {emp.status === 'inactive' && (
                    <div className="text-xs text-[var(--status-warning)] mt-0.5 tabular-nums">
                      {emp.endDateIso
                        ? t(`پایان همکاری در ${jalaliDateLabel(emp.endDateIso)}`, `Left on ${jalaliDateLabel(emp.endDateIso)}`)
                        : t('پایان همکاری', 'Left')}
                    </div>
                  )}
                </div>
                <div className="text-left tabular-nums">
                  <div className="font-bold text-sm">
                    {emp.baseSalaryRial > 0 ? formatToman(emp.baseSalaryRial) : t('بدون حقوق پایه', 'No base salary')}
                  </div>
                  <div className="text-[12px] text-[var(--text-secondary)]">{t('مساعده:', 'Advances:')} {formatToman(emp.advancesRial)}</div>
                </div>
              </div>
              {openForm?.id === emp.id ? (
                openForm.step === 'edit' ? (
                  <EmployeeForm
                    name={t(`ویرایش ${emp.fullName}`, `Edit ${emp.fullName}`)}
                    employee={emp}
                    submitLabel={t('ذخیره', 'Save')}
                    busy={busy}
                    onCancel={close}
                    onSubmit={async (body) => {
                      const saved = await onSave(`employee:${emp.id}`, `/api/hr/employees/${emp.id}`, body, t('خطا در ویرایش پرونده همکار', 'Employee could not be changed'), t('پرونده همکار اصلاح شد ✓', 'Employee updated ✓'));
                      if (saved) close();
                      return saved;
                    }}
                  />
                ) : (
                  <EndForm
                    employee={emp}
                    busy={busy}
                    onCancel={close}
                    onEnd={async (endDateIso) => {
                      const saved = await onSave(`employee-status:${emp.id}`, `/api/hr/employees/${emp.id}/status`, { status: 'inactive', endDateIso }, t('خطا در ثبت پایان همکاری', 'The end of work could not be saved'), t('پایان همکاری ثبت شد ✓', 'End of work saved ✓'));
                      if (saved) close();
                    }}
                  />
                )
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" aria-label={t(`ویرایش ${emp.fullName}`, `Edit ${emp.fullName}`)} onClick={() => setOpenForm({ id: emp.id, step: 'edit' })} className={quietButton}>
                    {t('ویرایش', 'Edit')}
                  </button>
                  {emp.status === 'active' ? (
                    <button type="button" aria-label={t(`پایان همکاری ${emp.fullName}`, `End work of ${emp.fullName}`)} onClick={() => setOpenForm({ id: emp.id, step: 'end' })} className={quietButton}>
                      {t('پایان همکاری', 'End work')}
                    </button>
                  ) : (
                    <ConfirmAction
                      className={quietButton}
                      disabled={busy}
                      question={t(`«${emp.fullName}» دوباره مشغول به کار است و در لیست‌های حقوق بعدی می‌آید؟`, `Is ${emp.fullName} back at work and on the next payroll lists?`)}
                      confirmLabel={t('بله، برگشت', 'Yes, back')}
                      onConfirm={async () => {
                        await onSave(`employee-status:${emp.id}`, `/api/hr/employees/${emp.id}/status`, { status: 'active' }, t('خطا در ثبت بازگشت به کار', 'The return could not be saved'), t('بازگشت به کار ثبت شد ✓', 'Back at work ✓'));
                      }}
                    >
                      {t(`بازگشت ${emp.fullName} به کار`, `Take ${emp.fullName} up again`)}
                    </ConfirmAction>
                  )}
                </div>
              )}
            </div>
          )}</PagedItems>
        )}
      </div>
    </>
  );
}

const tomanText = (rial: number | undefined) => (rial ? String(rialToToman(rial)) : '');

function EmployeeForm({
  name,
  employee,
  submitLabel,
  busy,
  onCancel,
  onSubmit,
}: {
  name: string;
  /** The file being corrected; a new colleague starts from empty fields. */
  employee?: EmployeeRecord;
  submitLabel: string;
  busy: boolean;
  onCancel?: () => void;
  onSubmit: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const initial = {
    fullName: employee?.fullName ?? '',
    roleTitle: employee?.roleTitle ?? 'فروشنده / همکار',
    phone: employee?.phone ?? '',
    salary: tomanText(employee?.baseSalaryRial),
    advances: tomanText(employee?.advancesRial),
    hireDateIso: employee?.hireDateIso ?? todayIsoDate(),
  };
  const [form, setForm] = useState(initial);
  const edit = (patch: Partial<typeof form>) => setForm((prev) => ({ ...prev, ...patch }));

  return (
    <LabeledForm
      name={name}
      submitLabel={submitLabel}
      busy={busy}
      onCancel={onCancel}
      className={employee ? 'p-3 rounded-2xl bg-[var(--bg-surface-muted)] space-y-3' : 'space-y-3'}
      onSubmit={() => {
        // A figure nobody touched goes back exactly as it was, odd rials included.
        const baseSalaryRial = employee && form.salary === initial.salary ? employee.baseSalaryRial : parseTomanToRial(form.salary);
        const advancesRial = employee && form.advances === initial.advances ? employee.advancesRial : optionalRial(form.advances);
        if (form.fullName.trim().length < 2) return t('نام و نام خانوادگی را وارد کنید.', 'Enter the full name.');
        if (baseSalaryRial === null) return amountProblem(t('حقوق پایه', 'Base salary'));
        if (advancesRial === null) return amountProblem(t('مساعده', 'Advances'));
        if (!form.hireDateIso) return t('تاریخ شروع به کار را انتخاب کنید.', 'Choose the start date.');
        return onSubmit({
          fullName: form.fullName.trim(),
          roleTitle: form.roleTitle.trim(),
          phone: form.phone.trim(),
          baseSalaryRial,
          advancesRial,
          hireDateIso: form.hireDateIso,
        }).then((saved) => {
          if (saved && !employee) setForm(initial);
        });
      }}
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
        <Labeled label={t('نام و نام خانوادگی', 'Full name')}>
          <input type="text" value={form.fullName} onChange={(e) => edit({ fullName: e.target.value })} className={fieldClass} />
        </Labeled>
        <Labeled label={t('سمت شغلی', 'Role title')}>
          <input type="text" value={form.roleTitle} onChange={(e) => edit({ roleTitle: e.target.value })} className={fieldClass} />
        </Labeled>
        <Labeled label={t('شماره موبایل (اختیاری)', 'Phone (optional)')}>
          <input type="tel" value={form.phone} onChange={(e) => edit({ phone: e.target.value })} className={`${fieldClass} tabular-nums`} />
        </Labeled>
        <Labeled label={t('تاریخ شروع به کار', 'Start date')} hint={form.hireDateIso ? jalaliDateLabel(form.hireDateIso) : undefined}>
          <input type="date" value={form.hireDateIso} onChange={(e) => edit({ hireDateIso: e.target.value })} className={fieldClass} />
        </Labeled>
        <Labeled
          label={t('حقوق پایه در ماه (تومان)', 'Base salary a month (Toman)')}
          hint={employee ? t('از لیست حقوق بعدی حساب می‌شود.', 'Counts from the next payroll list.') : undefined}
        >
          <input type="text" inputMode="numeric" value={form.salary} onChange={(e) => edit({ salary: e.target.value })} className={`${fieldClass} tabular-nums`} />
        </Labeled>
        <Labeled label={t('مساعده‌ای که هنوز بدهکار است (تومان، اختیاری)', 'Advance still owed (Toman, optional)')}>
          <input type="text" inputMode="numeric" value={form.advances} onChange={(e) => edit({ advances: e.target.value })} className={`${fieldClass} tabular-nums`} />
        </Labeled>
      </div>
    </LabeledForm>
  );
}

function EndForm({ employee, busy, onCancel, onEnd }: { employee: EmployeeRecord; busy: boolean; onCancel: () => void; onEnd: (endDateIso: string) => Promise<void> }) {
  const { t } = useI18n();
  const [endDateIso, setEndDateIso] = useState(todayIsoDate());
  return (
    <LabeledForm
      name={t(`پایان همکاری ${employee.fullName}`, `End work of ${employee.fullName}`)}
      submitLabel={t('بله، ثبت شود', 'Yes, save')}
      busy={busy}
      onCancel={onCancel}
      className="p-3 rounded-2xl bg-[var(--bg-surface-muted)] space-y-3 text-xs"
      onSubmit={() => (endDateIso ? onEnd(endDateIso) : t('تاریخ پایان همکاری را انتخاب کنید.', 'Choose the last day of work.'))}
    >
      <p className="leading-relaxed">
        {t(
          'از این پس در لیست حقوق نمی‌آید. اگر حقوق آخرین ماه او مانده است، اول لیست آن ماه را بسازید. پرونده و سابقهٔ او پاک نمی‌شود.',
          'They leave future payroll lists. If their last month is still unpaid, make that list first. The file and its history stay.'
        )}
        {employee.advancesRial > 0 && ` ${t(`${formatToman(employee.advancesRial)} مساعدهٔ او هنوز مانده است.`, `${formatToman(employee.advancesRial)} of advances is still owed.`)}`}
      </p>
      <Labeled label={t('آخرین روز کار', 'Last day of work')} hint={endDateIso ? jalaliDateLabel(endDateIso) : undefined}>
        <input type="date" min={employee.hireDateIso} max={todayIsoDate()} value={endDateIso} onChange={(e) => setEndDateIso(e.target.value)} className={fieldClass} />
      </Labeled>
    </LabeledForm>
  );
}
