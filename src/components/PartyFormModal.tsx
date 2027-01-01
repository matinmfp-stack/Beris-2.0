import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { materialise } from '../lib/motion.ts';
import { AlertCircle, X } from 'lucide-react';
import { DateInput } from './forms/DateInput.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { goToUnreadNumber, TypedNumberInput } from './forms/TypedNumberInput.tsx';
import { useFormDialog } from './os/useFormDialog.tsx';
import type {
  CustomerGroup,
  Party,
  PartyOrganizationType,
  PartyType,
  PricingTier,
  UserAccount,
} from '../engine/types.ts';

interface PartyFormModalProps {
  open: boolean;
  party?: Party | null;
  users: UserAccount[];
  onClose: () => void;
  onSave: (payload: Record<string, unknown>, existingParty?: Party | null) => Promise<void>;
}

const CUSTOMER_GROUP_OPTIONS: Array<{ value: CustomerGroup; label: string }> = [
  { value: 'hospital', label: 'بیمارستان' },
  { value: 'clinic', label: 'درمانگاه / کلینیک' },
  { value: 'pharmacy', label: 'داروخانه' },
  { value: 'doctor_office', label: 'مطب / پزشک' },
  { value: 'distributor', label: 'شرکت پخش / همکار' },
  { value: 'wholesale', label: 'عمده‌فروش' },
  { value: 'retail', label: 'فروشگاه / خرد' },
];

const PRICING_TIER_OPTIONS: Array<{ value: PricingTier; label: string }> = [
  { value: 'standard', label: 'استاندارد' },
  { value: 'wholesale', label: 'عمده / همکار' },
  { value: 'institutional', label: 'بیمارستانی / سازمانی' },
  { value: 'vip', label: 'ویژه (VIP)' },
];

const NEW_CREDIT_LIMIT_RIAL = 500_000_000;

export function PartyFormModal({ open, party, users, onClose, onSave }: PartyFormModalProps) {
  const isEdit = Boolean(party);
  const [formTab, setFormTab] = useState<'identity' | 'commercial' | 'address'>('identity');

  const [name, setName] = useState('');
  const [type, setType] = useState<PartyType>('customer');
  const [customerGroup, setCustomerGroup] = useState<CustomerGroup>('clinic');
  const [phone, setPhone] = useState('');
  const [secondaryPhone, setSecondaryPhone] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [email, setEmail] = useState('');
  const [nationalOrEconomicId, setNationalOrEconomicId] = useState('');

  const [pricingTier, setPricingTier] = useState<PricingTier>('standard');
  const [contractDiscountBps, setContractDiscountBps] = useState<number | null>(null);
  const [creditLimitRial, setCreditLimitRial] = useState<number | null>(NEW_CREDIT_LIMIT_RIAL);
  const [paymentTermsDays, setPaymentTermsDays] = useState<number | null>(30);
  const [assignedSalespersonId, setAssignedSalespersonId] = useState('');
  const [suppliedCategoriesText, setSuppliedCategoriesText] = useState('');
  const [suppliedBrandsText, setSuppliedBrandsText] = useState('');

  const [city, setCity] = useState('');
  const [address, setAddress] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [nextFollowUpIso, setNextFollowUpIso] = useState('');
  const [followUpNote, setFollowUpNote] = useState('');
  const [notes, setNotes] = useState('');

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const surface = materialise(useReducedMotion());
  const formRef = useRef<HTMLFormElement>(null);

  // Reset the form only when the modal opens or the edited record changes, never on a mere
  // identity change of `party`/`users` (a workspace refetch must not wipe what the user typed).
  const initializedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    const formKey = party?.id ?? '__new__';
    if (initializedKeyRef.current === formKey) return;
    initializedKeyRef.current = formKey;
    setError(null);
    setFormTab('identity');
    if (party) {
      setName(party.name);
      setType(party.type);
      setCustomerGroup(party.customerGroup ?? 'clinic');
      setPhone(party.phone ?? '');
      setSecondaryPhone(party.secondaryPhone ?? '');
      setContactPerson(party.contactPerson ?? '');
      setEmail(party.email ?? '');
      setNationalOrEconomicId(party.nationalOrEconomicId ?? '');
      setPricingTier(party.pricingTier ?? 'standard');
      setContractDiscountBps(party.contractDiscountBps || null);
      setCreditLimitRial(party.creditLimitRial ?? 0);
      setPaymentTermsDays(party.paymentTermsDays ?? 30);
      setAssignedSalespersonId(party.assignedSalespersonId ?? '');
      setSuppliedCategoriesText((party.suppliedCategories ?? []).join('، '));
      setSuppliedBrandsText((party.suppliedBrands ?? []).join('، '));
      setCity(party.city ?? '');
      setAddress(party.address ?? '');
      setPostalCode(party.postalCode ?? '');
      setNextFollowUpIso(party.nextFollowUpIso ?? '');
      setFollowUpNote(party.followUpNote ?? '');
      setNotes(party.notes ?? '');
    } else {
      setName('');
      setType('customer');
      setCustomerGroup('clinic');
      setPhone('');
      setSecondaryPhone('');
      setContactPerson('');
      setEmail('');
      setNationalOrEconomicId('');
      setPricingTier('standard');
      setContractDiscountBps(null);
      setCreditLimitRial(NEW_CREDIT_LIMIT_RIAL);
      setPaymentTermsDays(30);
      setAssignedSalespersonId(users.find((u) => u.role === 'salesperson')?.id ?? '');
      setSuppliedCategoriesText('');
      setSuppliedBrandsText('');
      setCity('تهران');
      setAddress('');
      setPostalCode('');
      setNextFollowUpIso('');
      setFollowUpNote('');
      setNotes('');
    }
  }, [open, party, users]);

  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({ open, panelRef: formRef, onClose, busy });

  if (!open) return null;

  const mapOrganizationType = (grp: CustomerGroup): PartyOrganizationType => {
    if (grp === 'hospital' || grp === 'clinic' || grp === 'pharmacy' || grp === 'distributor') {
      return grp;
    }
    return 'retail';
  };

  const splitChips = (txt: string) =>
    txt
      .split(/[،,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (name.trim().length < 2) {
      setError('نام مشتری یا تأمین‌کننده حداقل باید ۲ کاراکتر باشد.');
      return;
    }
    if (goToUnreadNumber(formRef.current)) return;
    if ((contractDiscountBps ?? 0) > 5000) {
      setFormTab('commercial');
      setError('تخفیف قراردادی بیشتر از ۵۰ درصد پذیرفته نمی‌شود.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const spUser = users.find((u) => u.id === assignedSalespersonId);

      const payload: Record<string, unknown> = {
        name: name.trim(),
        type,
        customerGroup,
        organizationType: mapOrganizationType(customerGroup),
        phone: phone.trim(),
        secondaryPhone: secondaryPhone.trim() || undefined,
        contactPerson: contactPerson.trim() || undefined,
        email: email.trim() || undefined,
        nationalOrEconomicId: nationalOrEconomicId.trim(),
        pricingTier,
        contractDiscountBps: contractDiscountBps ?? 0,
        creditLimitRial: creditLimitRial ?? 0,
        paymentTermsDays: paymentTermsDays ?? 30,
        assignedSalespersonId: assignedSalespersonId || undefined,
        assignedSalespersonName: spUser?.name,
        suppliedCategories: splitChips(suppliedCategoriesText),
        suppliedBrands: splitChips(suppliedBrandsText),
        city: city.trim() || undefined,
        address: address.trim() || undefined,
        postalCode: postalCode.trim() || undefined,
        nextFollowUpIso: nextFollowUpIso.trim() || undefined,
        followUpNote: followUpNote.trim() || undefined,
        notes: notes.trim(),
      };
      if (isEdit && party?.version !== undefined) {
        payload.expectedVersion = party.version;
      }

      await onSave(payload, party);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره پرونده طرف‌حساب');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <motion.form
        ref={formRef}
        {...dialogProps}
        aria-labelledby="party-title"
        onSubmit={handleSubmit}
        initial={surface.initial}
        animate={surface.animate}
        style={{ transformOrigin: '50% 100%', boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        className="relative z-10 w-full max-w-2xl frosted-surface border border-[var(--border-hairline)] sm:rounded-3xl rounded-t-3xl p-5 max-h-[90vh] overflow-y-auto space-y-4"
      >
        <div className="flex items-center justify-between pb-3 border-b border-[var(--border-hairline)]">
          <div>
            <h2 id="party-title" className="text-lg font-bold">
              {isEdit ? `ویرایش پرونده: ${party?.name}` : 'ایجاد پرونده جدید مشتری / تأمین‌کننده'}
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              مشخصات هویتی، شرایط تسویه و تعرفه، ویزیتور مسئول و اطلاعات پیگیری
            </p>
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="بستن"
            className="w-9 h-9 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 text-[var(--status-danger)] text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1 p-1 rounded-2xl bg-[var(--bg-surface-muted)]">
          {[
            { id: 'identity' as const, label: '۱. هویت و تماس' },
            { id: 'commercial' as const, label: '۲. اعتبار، تعرفه و دسته‌بندی' },
            { id: 'address' as const, label: '۳. نشانی و پیگیری' },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => goToUnreadNumber(formRef.current) || setFormTab(t.id)}
              className={`flex-1 px-2.5 py-2 rounded-xl text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                formTab === t.id
                  ? 'bg-[var(--bg-surface)] text-[var(--brand-primary)] shadow-sm font-semibold'
                  : 'text-[var(--text-secondary)]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {formTab === 'identity' && (
          <div className="space-y-3 text-xs sm:text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label htmlFor="party-name" className="text-xs text-[var(--text-secondary)]">نام کامل شخص، مرکز یا شرکت *</label>
                <input
                  id="party-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="مثلاً بیمارستان میلاد / پخش تجهیزات پزشکی سینا"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>

              <div>
                <label htmlFor="party-type" className="text-xs text-[var(--text-secondary)]">نقش در کسب‌وکار</label>
                <select
                  id="party-type"
                  value={type}
                  onChange={(e) => setType(e.target.value as PartyType)}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                >
                  <option value="customer">مشتری</option>
                  <option value="supplier">تأمین‌کننده</option>
                  <option value="both">هم مشتری و هم تأمین‌کننده</option>
                </select>
              </div>

              <div>
                <label htmlFor="party-customerGroup" className="text-xs text-[var(--text-secondary)]">گروه / صنف مرکز</label>
                <select
                  id="party-customerGroup"
                  value={customerGroup}
                  onChange={(e) => setCustomerGroup(e.target.value as CustomerGroup)}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                >
                  {CUSTOMER_GROUP_OPTIONS.map((g) => (
                    <option key={g.value} value={g.value}>
                      {g.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="party-phone" className="text-xs text-[var(--text-secondary)]">شماره تماس اصلی</label>
                <input
                  id="party-phone"
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder="0912..."
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] tabular-nums"
                />
              </div>
              <div>
                <label htmlFor="party-secondaryPhone" className="text-xs text-[var(--text-secondary)]">شماره تماس دوم / ثابت</label>
                <input
                  id="party-secondaryPhone"
                  type="text"
                  value={secondaryPhone}
                  onChange={(e) => setSecondaryPhone(e.target.value)}
                  placeholder="021-..."
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="party-contactPerson" className="text-xs text-[var(--text-secondary)]">نام رابط / مسئول خرید یا فروش</label>
                <input
                  id="party-contactPerson"
                  type="text"
                  value={contactPerson}
                  onChange={(e) => setContactPerson(e.target.value)}
                  placeholder="مثلاً خانم کریمی (تدارکات)"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
              <div>
                <label htmlFor="party-nationalOrEconomicId" className="text-xs text-[var(--text-secondary)]">کد ملی / شناسه اقتصادی</label>
                <input
                  id="party-nationalOrEconomicId"
                  type="text"
                  value={nationalOrEconomicId}
                  onChange={(e) => setNationalOrEconomicId(e.target.value)}
                  placeholder="اختیاری (برای فاکتور رسمی)"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] tabular-nums"
                />
              </div>

              <div className="sm:col-span-2">
                <label htmlFor="party-email" className="text-xs text-[var(--text-secondary)]">ایمیل</label>
                <input
                  id="party-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="info@example.ir"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
            </div>
          </div>
        )}

        {formTab === 'commercial' && (
          <div className="space-y-3 text-xs sm:text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="party-pricingTier" className="text-xs text-[var(--text-secondary)]">سطح تعرفه قیمت</label>
                <select
                  id="party-pricingTier"
                  value={pricingTier}
                  onChange={(e) => setPricingTier(e.target.value as PricingTier)}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                >
                  {PRICING_TIER_OPTIONS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>
              <TypedNumberInput
                label="تخفیف قراردادی (درصد)"
                placeholder="اگر ندارد، خالی"
                decimals={1}
                value={contractDiscountBps === null ? null : contractDiscountBps / 100}
                onChange={(pct) => setContractDiscountBps(pct === null ? null : Math.round(pct * 100))}
              />

              <MoneyInput label="سقف اعتبار نسیه" required valueRial={creditLimitRial} onChange={setCreditLimitRial} />
              <QuantityInput label="مهلت تسویهٔ معمول" unit="روز" required value={paymentTermsDays} onChange={setPaymentTermsDays} />

              <div className="sm:col-span-2">
                <label htmlFor="party-assignedSalespersonId" className="text-xs text-[var(--text-secondary)]">مسئول فروش / بازاریاب اختصاصی</label>
                <select
                  id="party-assignedSalespersonId"
                  value={assignedSalespersonId}
                  onChange={(e) => setAssignedSalespersonId(e.target.value)}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                >
                  <option value="">تعیین نشده</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} ({u.role})
                    </option>
                  ))}
                </select>
              </div>

              {(type === 'supplier' || type === 'both') && (
                <>
                  <div>
                    <label htmlFor="party-suppliedCategoriesText" className="text-xs text-[var(--text-secondary)]">گروه کالاهای تأمینی (با ویرگول جدا کنید)</label>
                    <input
                      id="party-suppliedCategoriesText"
                      type="text"
                      value={suppliedCategoriesText}
                      onChange={(e) => setSuppliedCategoriesText(e.target.value)}
                      placeholder="سرنگ، دستکش، آنژیوکت"
                      className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                    />
                  </div>
                  <div>
                    <label htmlFor="party-suppliedBrandsText" className="text-xs text-[var(--text-secondary)]">برندهای قابل تأمین (با ویرگول جدا کنید)</label>
                    <input
                      id="party-suppliedBrandsText"
                      type="text"
                      value={suppliedBrandsText}
                      onChange={(e) => setSuppliedBrandsText(e.target.value)}
                      placeholder="سوپا، آوا، حریر"
                      className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                    />
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {formTab === 'address' && (
          <div className="space-y-3 text-xs sm:text-sm">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="party-city" className="text-xs text-[var(--text-secondary)]">شهر / منطقه</label>
                <input
                  id="party-city"
                  type="text"
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  placeholder="مثلاً تهران - ولیعصر"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
              <div>
                <label htmlFor="party-postalCode" className="text-xs text-[var(--text-secondary)]">کد پستی</label>
                <input
                  id="party-postalCode"
                  type="text"
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] tabular-nums"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="party-address" className="text-xs text-[var(--text-secondary)]">نشانی دقیق</label>
                <input
                  id="party-address"
                  type="text"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                  placeholder="خیابان، پلاک، طبقه..."
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
              <div>
                <DateInput
                  label="تاریخ پیگیری بعدی"
                  value={nextFollowUpIso}
                  onChange={setNextFollowUpIso}
                  className="w-full px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label htmlFor="party-followUpNote" className="text-xs text-[var(--text-secondary)]">موضوع پیگیری بعدی</label>
                <input
                  id="party-followUpNote"
                  type="text"
                  value={followUpNote}
                  onChange={(e) => setFollowUpNote(e.target.value)}
                  placeholder="مثلاً تمدید سفارش ماهانه دستکش"
                  className="w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor="party-notes" className="text-xs text-[var(--text-secondary)]">توضیحات کلی پرونده</label>
                <textarea
                  id="party-notes"
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full mt-1 px-3 py-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                />
              </div>
            </div>
          </div>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-[var(--border-hairline)]">
          <button
            type="button"
            onClick={requestClose}
            className="min-h-[42px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
          >
            انصراف
          </button>
          <button
            type="submit"
            disabled={busy || name.trim().length < 2}
            className="min-h-[42px] px-6 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-sm font-semibold disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'در حال ذخیره...' : isEdit ? 'ذخیره تغییرات پرونده' : 'ثبت طرف‌حساب'}
          </button>
        </div>
      </motion.form>
      {leaveQuestion}
    </div>
  );
}
