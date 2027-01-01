import { useMemo, useState } from 'react';
import { addDaysIso, todayIsoDate } from '../engine/jalali.ts';
import { formatBpsFa } from '../engine/persian.ts';
import { useI18n } from '../i18n/index.tsx';
import { mutateApiJson } from '../lib/apiClient.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { partyOption, SearchSelect } from './forms/SearchSelect.tsx';
import { TypedNumberInput } from './forms/TypedNumberInput.tsx';
import { fieldClass, Labeled, LabeledForm } from './LabeledForm.tsx';

/** A price contract of one customer. It lowers the price of every later sale, so nothing in it is filled in beforehand. */
export function ContractForm({ workspace, token, onSaved }: {
  workspace: WorkspaceSnapshot;
  token: string;
  onSaved: (message: string) => Promise<void>;
}) {
  const { t, formatNum } = useI18n();
  const { run, isBusy } = useAsyncAction();
  const [partyId, setPartyId] = useState('');
  const [title, setTitle] = useState('');
  const [discountPct, setDiscountPct] = useState<number | null>(null);
  const [days, setDays] = useState<number | null>(null);
  const buyers = useMemo(() => workspace.parties.filter((p) => p.type !== 'supplier').map(partyOption), [workspace.parties]);
  const labelClassName = 'block space-y-1 [&>label]:block text-[var(--text-secondary)]';

  return (
    <LabeledForm
      name={t('ثبت قرارداد', 'Save contract')}
      submitLabel={t('ثبت قرارداد', 'Save')}
      busy={isBusy('contract')}
      className="soft-card p-5 space-y-3 text-xs"
      onSubmit={() => {
        if (!partyId) return t('مشتری را انتخاب کنید.', 'Choose the customer.');
        if (!title.trim()) return t('عنوان قرارداد را بنویسید.', 'Write the title.');
        if (discountPct === null) return t('درصد تخفیف را بنویسید؛ اگر تخفیف ندارد، صفر.', 'Write the discount; zero if there is none.');
        if (discountPct > 50) return t('تخفیف قراردادی بیشتر از ۵۰ درصد پذیرفته نمی‌شود.', 'A contract discount cannot be above 50 percent.');
        if (days === null) return t('مهلت تسویه را بنویسید؛ برای فروش نقدی، صفر.', 'Write the days to pay; zero for cash.');
        return run('contract', async (idempotencyKey) => {
          const today = todayIsoDate();
          await mutateApiJson({
            url: '/api/contracts', method: 'POST', token, idempotencyKey,
            body: { partyId, title: title.trim(), discountBps: Math.round(discountPct * 100), paymentTermsDays: days, startDateIso: today, endDateIso: addDaysIso(today, 365) },
          });
          const name = buyers.find((p) => p.id === partyId)?.name ?? '';
          setPartyId('');
          setTitle('');
          setDiscountPct(null);
          setDays(null);
          await onSaved(t(
            `قرارداد «${name}» ثبت شد: ${formatBpsFa(Math.round(discountPct * 100))} تخفیف و ${formatNum(days)} روز مهلت در فروش‌های بعدی پیشنهاد می‌شود.`,
            `Contract of ${name} saved: ${discountPct}% and ${days} days will be offered in later sales.`
          ));
        });
      }}
    >
      <h2 className="text-sm font-bold">{t('ثبت قرارداد قیمت‌گذاری بیمارستانی و کلینیکی', 'Institutional Contract & Pricing')}</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 items-start">
        <Labeled label={t('مشتری', 'Customer')}>
          <SearchSelect ariaLabel={t('مشتری', 'Customer')} options={buyers} value={partyId} onChange={setPartyId} placeholder={t('انتخاب کنید', 'Choose')} className={fieldClass} />
        </Labeled>
        <Labeled label={t('عنوان قرارداد', 'Contract title')}>
          <input type="text" value={title} onChange={(e) => setTitle(e.target.value)} className={fieldClass} />
        </Labeled>
        <TypedNumberInput label={t('تخفیف (درصد)', 'Discount (%)')} decimals={1} value={discountPct} onChange={setDiscountPct} className={fieldClass} labelClassName={labelClassName} />
        <QuantityInput label={t('مهلت تسویه', 'Days to pay')} unit={t('روز', 'days')} value={days} onChange={setDays} className={fieldClass} labelClassName={labelClassName} />
      </div>
    </LabeledForm>
  );
}
