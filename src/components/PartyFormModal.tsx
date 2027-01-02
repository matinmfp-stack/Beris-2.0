import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { materialise } from '../lib/motion.ts';
import { AlertCircle, ChevronDown, X } from 'lucide-react';
import { DateInput } from './forms/DateInput.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { goToUnreadNumber, TypedNumberInput } from './forms/TypedNumberInput.tsx';
import { useFormDialog } from './os/useFormDialog.tsx';
import { roleLabelFa } from '../engine/auditText.ts';
import { toAsciiDigits, toPersianDigits } from '../engine/persian.ts';
import { partyGroups, similarParties, type PartySide } from '../lib/partyDraft.ts';
import type { CustomerGroup, Party, PartyOrganizationType, PartyType, PricingTier, UserAccount } from '../engine/types.ts';

interface PartyFormModalProps {
  open: boolean;
  party?: Party | null;
  /** What a new one starts as: the sheet is opened for a customer or for a supplier, never for "a party". */
  kind?: PartySide;
  /** The name a new one starts with: what was looked for in the list and not found. */
  startName?: string;
  /** The kinds this person may add. With both, a new sheet can be turned from one into the other. */
  sides?: readonly PartySide[];
  users: UserAccount[];
  /** The parties this person sees, so that the one being typed is not added twice. */
  parties?: readonly Party[];
  /** The business has the medical part on: its groups are offered. */
  medical?: boolean;
  /** This person sets the credit limit, the terms, the discount and the seller. The server decides the same. */
  decides?: boolean;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>, existingParty?: Party | null) => Promise<void>;
  /** Leaves the sheet for a party that is already in the list. */
  onOpenExisting?: (partyId: string) => void;
}

const PRICE_KINDS: Array<{ value: PricingTier; label: string; medical?: string }> = [
  { value: 'standard', label: 'قیمت معمول' },
  { value: 'wholesale', label: 'قیمت عمده / همکار' },
  { value: 'institutional', label: 'قیمت سازمانی', medical: 'قیمت بیمارستانی / سازمانی' },
  { value: 'vip', label: 'قیمت مشتری ویژه' },
];

const WORDS = {
  customer: { fresh: 'مشتری تازه', name: 'نام مشتری', save: 'ثبت مشتری', hint: 'نام شخص یا فروشگاه', also: 'تأمین‌کننده هم هست' },
  supplier: { fresh: 'تأمین‌کنندهٔ تازه', name: 'نام تأمین‌کننده', save: 'ثبت تأمین‌کننده', hint: 'نام شخص یا شرکت', also: 'مشتری هم هست' },
} as const;

const FIELD = 'w-full mt-1 min-h-[44px] px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]';
const LABEL = 'block text-xs text-[var(--text-secondary)]';
const SECTION = 'text-xs font-semibold text-[var(--text-secondary)]';

function TextField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  /** A number that is not counted with (a phone, a code): shown in Persian digits whatever the keyboard writes. */
  numeric?: boolean;
  type?: 'text' | 'email' | 'tel';
  wide?: boolean;
  inputRef?: Ref<HTMLInputElement>;
}) {
  return (
    <div className={props.wide ? 'sm:col-span-2' : undefined}>
      <label htmlFor={props.id} className={LABEL}>{props.label}</label>
      <input
        id={props.id}
        ref={props.inputRef}
        type={props.type ?? 'text'}
        inputMode={props.type === 'tel' ? 'tel' : undefined}
        autoComplete="off"
        value={props.value}
        onChange={(e) => {
          const field = e.target;
          const shown = props.numeric ? toPersianDigits(field.value) : field.value;
          props.onChange(shown);
          // The digits change under the pen; it stays where it was, as long as it was not at the end anyway.
          const at = field.selectionStart;
          if (shown !== field.value && at !== null && at < shown.length) requestAnimationFrame(() => field.setSelectionRange(at, at));
        }}
        placeholder={props.placeholder}
        className={`${FIELD}${props.numeric ? ' tabular-nums' : ''}`}
      />
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3 pt-3 border-t border-[var(--border-hairline)]">
      <h3 className={SECTION}>{title}</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">{children}</div>
    </section>
  );
}

const organizationOf = (group: CustomerGroup): PartyOrganizationType =>
  group === 'hospital' || group === 'clinic' || group === 'pharmacy' || group === 'distributor' ? group : 'retail';

const listOf = (text: string) => text.split(/[،,]+/).map((part) => part.trim()).filter(Boolean);

/**
 * A new customer or supplier is a name and, if there is one, a number: the rest waits under «بیشتر» and nothing is
 * filled in for the person. One that is there already opens with everything in sight.
 */
export function PartyFormModal({ open, party, kind = 'customer', startName = '', sides, users, parties, medical = false, decides = false, onClose, onSave, onOpenExisting }: PartyFormModalProps) {
  const isEdit = Boolean(party);
  const [moreOpen, setMoreOpen] = useState(false);
  /** The one just saved with «ثبت و بعدی», until something new is written. */
  const [savedName, setSavedName] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [newSide, setNewSide] = useState<PartySide>(kind);

  const [name, setName] = useState('');
  const [type, setType] = useState<PartyType>('customer');
  const [customerGroup, setCustomerGroup] = useState<CustomerGroup | ''>('');
  const [phone, setPhone] = useState('');
  const [secondaryPhone, setSecondaryPhone] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [email, setEmail] = useState('');
  const [nationalOrEconomicId, setNationalOrEconomicId] = useState('');

  const [pricingTier, setPricingTier] = useState<PricingTier>('standard');
  const [contractDiscountBps, setContractDiscountBps] = useState<number | null>(null);
  const [creditLimitRial, setCreditLimitRial] = useState<number | null>(null);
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
    const formKey = party?.id ?? `__new__${kind}`;
    if (initializedKeyRef.current === formKey) return;
    initializedKeyRef.current = formKey;
    setError(null);
    setSavedName(null);
    setMoreOpen(Boolean(party));
    setNewSide(kind);
    setName(party?.name ?? startName);
    setType(party?.type ?? kind);
    setCustomerGroup(party?.customerGroup ?? '');
    setPhone(toPersianDigits(party?.phone ?? ''));
    setSecondaryPhone(toPersianDigits(party?.secondaryPhone ?? ''));
    setContactPerson(party?.contactPerson ?? '');
    setEmail(party?.email ?? '');
    setNationalOrEconomicId(toPersianDigits(party?.nationalOrEconomicId ?? ''));
    setPricingTier(party?.pricingTier ?? 'standard');
    setContractDiscountBps(party?.contractDiscountBps || null);
    // No limit is an empty field, for a new party and for one nobody has set a limit for.
    setCreditLimitRial(party?.creditLimitRial || null);
    setPaymentTermsDays(party?.paymentTermsDays ?? 30);
    setAssignedSalespersonId(party?.assignedSalespersonId ?? '');
    setSuppliedCategoriesText((party?.suppliedCategories ?? []).join('، '));
    setSuppliedBrandsText((party?.suppliedBrands ?? []).join('، '));
    setCity(party?.city ?? '');
    setAddress(party?.address ?? '');
    setPostalCode(toPersianDigits(party?.postalCode ?? ''));
    setNextFollowUpIso(party?.nextFollowUpIso ?? '');
    setFollowUpNote(party?.followUpNote ?? '');
    setNotes(party?.notes ?? '');
  }, [open, party, kind, startName]);

  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({ open, panelRef: formRef, onClose, busy, kept: savedName !== null });

  if (!open) return null;

  const side: PartySide = isEdit ? (type === 'supplier' ? 'supplier' : 'customer') : newSide;
  const mayTurn = !isEdit && !!sides?.includes('customer') && sides.includes('supplier');
  const words = WORDS[side];
  const buys = type !== 'supplier';
  const supplies = type !== 'customer';
  const groups = partyGroups(medical, customerGroup);
  const similar = similarParties(parties ?? [], { name, phone }, party?.id).slice(0, 3);
  const canSave = !busy && name.trim().length >= 2;

  /** What is under «بیشتر», said on the button so that nobody opens it to find out. */
  const moreHolds = [
    'نشانی',
    buys && 'گروه',
    decides && buys && 'سقف نسیه و فروشنده',
    decides && !buys && 'مهلت تسویه',
    supplies && 'کالاهایی که می‌آورد',
    'یادداشت',
  ].filter(Boolean).join('، ');

  /** `andNext`: the sheet stays open for the next one of the same kind. */
  const save = async (andNext: boolean) => {
    if (busy) return;
    const cleanName = name.trim();
    if (cleanName.length < 2) {
      setError('نام باید دست‌کم دو حرف باشد.');
      return;
    }
    if (goToUnreadNumber(formRef.current)) return;
    if ((contractDiscountBps ?? 0) > 5000) {
      setError('تخفیف قراردادی بیشتر از ۵۰ درصد پذیرفته نمی‌شود.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const seller = users.find((u) => u.id === assignedSalespersonId);
      const cleanPhone = toAsciiDigits(phone.trim());
      let payload: Record<string, unknown>;
      if (isEdit) {
        payload = {
          name: cleanName,
          type,
          phone: cleanPhone,
          customerGroup,
          secondaryPhone: toAsciiDigits(secondaryPhone.trim()) || undefined,
          contactPerson: contactPerson.trim() || undefined,
          email: email.trim() || undefined,
          nationalOrEconomicId: toAsciiDigits(nationalOrEconomicId.trim()),
          suppliedCategories: listOf(suppliedCategoriesText),
          suppliedBrands: listOf(suppliedBrandsText),
          city: city.trim() || undefined,
          address: address.trim() || undefined,
          postalCode: toAsciiDigits(postalCode.trim()) || undefined,
          nextFollowUpIso: nextFollowUpIso.trim() || undefined,
          followUpNote: followUpNote.trim() || undefined,
          notes: notes.trim(),
        };
        if (customerGroup) payload.organizationType = organizationOf(customerGroup);
        // The terms go back only from one who decides them; from anybody else the server keeps what it has.
        if (decides) {
          Object.assign(payload, {
            pricingTier,
            contractDiscountBps: contractDiscountBps ?? 0,
            creditLimitRial: creditLimitRial ?? 0,
            paymentTermsDays: paymentTermsDays ?? 30,
            assignedSalespersonId,
            assignedSalespersonName: seller?.name ?? '',
          });
        }
        if (party?.version !== undefined) payload.expectedVersion = party.version;
      } else {
        // Only what was written is sent: the server has its own plain starting values for the rest.
        payload = { name: cleanName, type, phone: cleanPhone };
        const written: Record<string, string> = {
          secondaryPhone: toAsciiDigits(secondaryPhone.trim()),
          contactPerson: contactPerson.trim(),
          email: email.trim(),
          nationalOrEconomicId: toAsciiDigits(nationalOrEconomicId.trim()),
          city: city.trim(),
          address: address.trim(),
          postalCode: toAsciiDigits(postalCode.trim()),
          nextFollowUpIso: nextFollowUpIso.trim(),
          followUpNote: followUpNote.trim(),
          notes: notes.trim(),
        };
        for (const [key, value] of Object.entries(written)) if (value) payload[key] = value;
        if (buys && customerGroup) Object.assign(payload, { customerGroup, organizationType: organizationOf(customerGroup) });
        if (supplies) {
          const goods = listOf(suppliedCategoriesText);
          const brands = listOf(suppliedBrandsText);
          if (goods.length) payload.suppliedCategories = goods;
          if (brands.length) payload.suppliedBrands = brands;
        }
        if (decides) {
          if (paymentTermsDays !== null && paymentTermsDays !== 30) payload.paymentTermsDays = paymentTermsDays;
          if (buys) {
            if (pricingTier !== 'standard') payload.pricingTier = pricingTier;
            if (contractDiscountBps) payload.contractDiscountBps = contractDiscountBps;
            if (creditLimitRial) payload.creditLimitRial = creditLimitRial;
            if (seller) Object.assign(payload, { assignedSalespersonId: seller.id, assignedSalespersonName: seller.name });
          }
        }
      }

      await onSave(payload, party);
      if (!andNext) {
        onClose();
        return;
      }
      // What differs from one to the next is emptied; the group, the city and the seller of a run stay.
      setSavedName(cleanName);
      setName('');
      setPhone('');
      setSecondaryPhone('');
      setContactPerson('');
      setEmail('');
      setNationalOrEconomicId('');
      setAddress('');
      setPostalCode('');
      setNextFollowUpIso('');
      setFollowUpNote('');
      setNotes('');
      setCreditLimitRial(null);
      setContractDiscountBps(null);
      bodyRef.current?.scrollTo?.({ top: 0 });
      nameRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ثبت نشد. دوباره امتحان کنید.');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void save(false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <motion.form
        ref={formRef}
        {...dialogProps}
        aria-labelledby="party-title"
        onSubmit={handleSubmit}
        onChange={() => savedName !== null && setSavedName(null)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey) || isEdit) return;
          e.preventDefault();
          void save(true);
        }}
        initial={surface.initial}
        animate={surface.animate}
        style={{ transformOrigin: '50% 100%', boxShadow: 'var(--edge-highlight), var(--shadow-floating)' }}
        // The name above and the buttons below stay in sight; only what is between them scrolls.
        className={`relative z-10 w-full ${moreOpen ? 'max-w-2xl' : 'max-w-lg'} frosted-surface border border-[var(--border-hairline)] sm:rounded-3xl rounded-t-3xl max-h-[90vh] flex flex-col`}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3 border-b border-[var(--border-hairline)]">
          <div className="min-w-0">
            <h2 id="party-title" className="text-lg font-bold break-words">{isEdit ? `ویرایش ${party?.name}` : words.fresh}</h2>
            {!isEdit && <p className="text-xs text-[var(--text-secondary)] mt-0.5">نام کافی است؛ بقیه را هر وقت خواستید کامل کنید.</p>}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="بستن"
            className="shrink-0 w-11 h-11 sm:w-9 sm:h-9 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div ref={bodyRef} className="flex-1 min-h-0 overflow-y-auto px-5 py-4 space-y-4">
        {savedName !== null && (
          <p role="status" className="p-3 rounded-xl bg-[var(--bg-surface-muted)] text-xs text-[var(--status-success)]">
            «{savedName}» ثبت شد. بعدی را بنویسید.
          </p>
        )}

        {mayTurn && (
          <div role="group" aria-label="نوع" className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--bg-surface-muted)]">
            {(['customer', 'supplier'] as const).map((each) => (
              <button
                key={each}
                type="button"
                aria-pressed={side === each}
                onClick={() => {
                  setNewSide(each);
                  setType(each);
                }}
                className={`min-h-[44px] sm:min-h-[36px] px-4 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  side === each ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
                }`}
              >
                {each === 'customer' ? 'مشتری' : 'تأمین‌کننده'}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <TextField id="party-name" label={isEdit && type === 'both' ? 'نام' : words.name} value={name} onChange={setName} placeholder={words.hint} inputRef={nameRef} />
          <TextField id="party-phone" label="شماره تماس (اختیاری)" value={phone} onChange={setPhone} placeholder="۰۹۱۲…" type="tel" numeric />
        </div>

        {similar.length > 0 && (
          <div role="note" aria-label="در فهرست هست" className="p-3 rounded-xl bg-[var(--bg-surface-muted)] text-xs leading-relaxed space-y-1">
            {similar.map(({ party: found, by }) => (
              <p key={found.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>با همین {by === 'phone' ? 'شماره' : 'نام'} «{found.name}» در فهرست هست.</span>
                {onOpenExisting && (
                  <button
                    type="button"
                    aria-label={`باز کردن «${found.name}»`}
                    onClick={() => onOpenExisting(found.id)}
                    className="min-h-[44px] sm:min-h-[32px] px-1 font-semibold text-[var(--brand-primary)] cursor-pointer"
                  >
                    باز کردن
                  </button>
                )}
              </p>
            ))}
          </div>
        )}

        {!isEdit && (
          <button
            type="button"
            aria-expanded={moreOpen}
            // A number that could not be read would be lost with its field, so it is settled first.
            onClick={() => (moreOpen && goToUnreadNumber(formRef.current)) || setMoreOpen(!moreOpen)}
            className="w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl bg-[var(--bg-surface-muted)] flex items-center justify-between gap-3 text-start cursor-pointer"
          >
            <span className="text-xs leading-relaxed">
              <span className="font-semibold text-[var(--text-primary)]">بیشتر</span>
              <span className="text-[var(--text-secondary)]"> {moreHolds}</span>
            </span>
            <ChevronDown aria-hidden className={`w-4 h-4 shrink-0 text-[var(--text-secondary)] transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
          </button>
        )}

        {moreOpen && (
          <div className="space-y-4 text-xs sm:text-sm">
            <Section title="تماس و نشانی">
              <TextField id="party-secondaryPhone" label="شماره تماس دوم" value={secondaryPhone} onChange={setSecondaryPhone} type="tel" numeric />
              <TextField id="party-contactPerson" label="نام رابط" value={contactPerson} onChange={setContactPerson} placeholder="کسی که با او حرف می‌زنید" />
              <TextField id="party-city" label="شهر" value={city} onChange={setCity} />
              <TextField id="party-postalCode" label="کد پستی" value={postalCode} onChange={setPostalCode} numeric />
              <TextField id="party-address" label="نشانی" value={address} onChange={setAddress} wide />
              <TextField id="party-nationalOrEconomicId" label="کد ملی یا شناسهٔ اقتصادی" value={nationalOrEconomicId} onChange={setNationalOrEconomicId} placeholder="برای فاکتور رسمی" numeric />
              <TextField id="party-email" label="ایمیل" value={email} onChange={setEmail} type="email" />
            </Section>

            <Section title={buys ? 'گروه و حساب' : 'حساب'}>
              {/* What a party is can be changed later only by one who decides its terms: the server refuses anybody else. */}
              {isEdit && decides && (
                <div>
                  <label htmlFor="party-type" className={LABEL}>نوع</label>
                  <select id="party-type" value={type} onChange={(e) => setType(e.target.value as PartyType)} className={FIELD}>
                    <option value="customer">مشتری</option>
                    <option value="supplier">تأمین‌کننده</option>
                    <option value="both">هم مشتری، هم تأمین‌کننده</option>
                  </select>
                </div>
              )}
              {!isEdit && (
                <label className="flex items-center gap-2.5 min-h-[44px] sm:col-span-2 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    checked={type === 'both'}
                    onChange={(e) => setType(e.target.checked ? 'both' : side)}
                    className="w-5 h-5 accent-[var(--brand-primary)]"
                  />
                  <span>{words.also}</span>
                </label>
              )}

              {buys && (
                <div>
                  <label htmlFor="party-customerGroup" className={LABEL}>گروه</label>
                  <select id="party-customerGroup" value={customerGroup} onChange={(e) => setCustomerGroup(e.target.value as CustomerGroup | '')} className={FIELD}>
                    <option value="">بدون گروه</option>
                    {groups.map((group) => (
                      <option key={group.value} value={group.value}>{group.label}</option>
                    ))}
                  </select>
                </div>
              )}

              {decides && buys && (
                <div>
                  <MoneyInput label="سقف نسیه" placeholder="خالی یعنی سقفی ندارد" className={FIELD} valueRial={creditLimitRial} onChange={setCreditLimitRial} />
                </div>
              )}
              {decides && <QuantityInput label="مهلت تسویه" unit="روز" required className={FIELD} value={paymentTermsDays} onChange={setPaymentTermsDays} />}

              {decides && buys && (
                <>
                  <div>
                    <label htmlFor="party-pricingTier" className={LABEL}>قیمتی که برایش می‌آید</label>
                    <select id="party-pricingTier" value={pricingTier} onChange={(e) => setPricingTier(e.target.value as PricingTier)} className={FIELD}>
                      {PRICE_KINDS.map((price) => (
                        <option key={price.value} value={price.value}>{(medical && price.medical) || price.label}</option>
                      ))}
                    </select>
                  </div>
                  <TypedNumberInput
                    label="تخفیف قراردادی (درصد)"
                    placeholder="اگر ندارد، خالی"
                    className={FIELD}
                    decimals={1}
                    value={contractDiscountBps === null ? null : contractDiscountBps / 100}
                    onChange={(pct) => setContractDiscountBps(pct === null ? null : Math.round(pct * 100))}
                  />
                  <div className="sm:col-span-2">
                    <label htmlFor="party-assignedSalespersonId" className={LABEL}>فروشندهٔ این مشتری</label>
                    <select id="party-assignedSalespersonId" value={assignedSalespersonId} onChange={(e) => setAssignedSalespersonId(e.target.value)} className={FIELD}>
                      <option value="">تعیین نشده</option>
                      {users.map((u) => (
                        <option key={u.id} value={u.id}>{u.name}، {roleLabelFa(u.role)}</option>
                      ))}
                    </select>
                    <p className="mt-1 text-xs text-[var(--text-secondary)]">فروشنده‌ای که فقط مشتری‌های خودش را می‌بیند، مشتریِ بی‌فروشنده را نمی‌بیند.</p>
                  </div>
                </>
              )}
            </Section>

            {supplies && (
              <Section title="آنچه می‌آورد">
                <TextField id="party-suppliedCategoriesText" label="کالاهایی که می‌آورد" value={suppliedCategoriesText} onChange={setSuppliedCategoriesText} placeholder="با ویرگول جدا کنید" />
                <TextField id="party-suppliedBrandsText" label="برندهایی که می‌آورد" value={suppliedBrandsText} onChange={setSuppliedBrandsText} placeholder="با ویرگول جدا کنید" />
              </Section>
            )}

            <Section title="پیگیری و یادداشت">
              <div>
                <DateInput label="روز پیگیری بعدی" value={nextFollowUpIso} onChange={setNextFollowUpIso} className={FIELD.replace('w-full mt-1 ', 'w-full ')} />
              </div>
              <TextField id="party-followUpNote" label="برای چه پیگیری شود" value={followUpNote} onChange={setFollowUpNote} />
              <div className="sm:col-span-2">
                <label htmlFor="party-notes" className={LABEL}>یادداشت</label>
                <textarea id="party-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className={FIELD} />
              </div>
            </Section>
          </div>
        )}

        </div>

        <div className="px-5 pt-3 pb-5 border-t border-[var(--border-hairline)] space-y-3">
        {error && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 text-[var(--status-danger)] text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <button type="button" onClick={requestClose} className="min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer">
            {savedName !== null ? 'پایان' : 'انصراف'}
          </button>
          {!isEdit && (
            <button
              type="button"
              onClick={() => void save(true)}
              disabled={!canSave}
              title="Ctrl+Enter"
              className="min-h-[44px] px-4 rounded-full border border-[var(--brand-primary)] text-[var(--brand-primary)] text-xs sm:text-sm font-semibold disabled:opacity-50 cursor-pointer"
            >
              ثبت و بعدی
            </button>
          )}
          <button
            type="submit"
            disabled={!canSave}
            className="min-h-[44px] px-6 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-xs sm:text-sm font-semibold disabled:opacity-50 cursor-pointer"
          >
            {busy ? 'در حال ثبت…' : isEdit ? 'ذخیره' : words.save}
          </button>
        </div>
        </div>
      </motion.form>
      {leaveQuestion}
    </div>
  );
}
