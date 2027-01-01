import type { EmployeeRecord } from '../engine/types.ts';
import type { PayrollRun } from '../engine/osContracts.ts';
import { useI18n } from '../i18n/index.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';

type ExtraField = 'overtimePayRial' | 'commissionRial' | 'loanDeductionRial';
/** What was typed, by person. A field that is not here was not touched; null was emptied. */
export type TypedExtras = Record<string, Partial<Record<ExtraField, number | null>>>;

/** What one person gets this month: what was typed, else what the draft of the same month already holds. */
export function payrollExtra(typed: TypedExtras, draft: PayrollRun | undefined, employeeId: string, field: ExtraField): number | null {
  const own = typed[employeeId]?.[field];
  return own !== undefined ? own : draft?.lines.find((l) => l.employeeId === employeeId)?.[field] || null;
}

const FIELDS: ReadonlyArray<[ExtraField, string, string]> = [
  ['overtimePayRial', 'اضافه‌کار', 'Overtime'],
  ['commissionRial', 'پورسانت', 'Commission'],
  ['loanDeductionRial', 'کسر وام', 'Loan deduction'],
];

/** Overtime, commission and loan of each person for the list that is about to be made (FIN-32). */
export function PayrollExtras({
  employees, draft, typed, onChange,
}: { employees: EmployeeRecord[]; draft?: PayrollRun; typed: TypedExtras; onChange: (next: TypedExtras) => void }) {
  const { t } = useI18n();
  return (
    <fieldset className="rounded-2xl border border-[var(--border-hairline)] p-3 text-xs">
      <legend className="px-1 font-semibold">{t('اضافه‌کار، پورسانت و کسر وام این ماه (اختیاری)', 'Overtime, commission and loan this month (optional)')}</legend>
      {/* Not paged: a number that cannot be read must stay on the page until it is put right. */}
      <ul className="max-h-[320px] overflow-y-auto divide-y divide-[var(--border-hairline)]">
        {employees.map((emp) => (
          <li key={emp.id} className="grid grid-cols-1 sm:grid-cols-4 gap-2 py-2.5 sm:items-end">
            <span className="font-medium sm:self-center">{emp.fullName}</span>
            {FIELDS.map(([field, fa, en]) => (
              <MoneyInput
                key={field}
                label={<>{t(fa, en)}<span className="sr-only">{` ${emp.fullName}`}</span></>}
                valueRial={payrollExtra(typed, draft, emp.id, field)}
                onChange={(rial) => onChange({ ...typed, [emp.id]: { ...typed[emp.id], [field]: rial } })}
              />
            ))}
          </li>
        ))}
      </ul>
    </fieldset>
  );
}
