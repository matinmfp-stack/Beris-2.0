import { useEffect, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { materialise } from '../lib/motion.ts';
import { AlertCircle, ChevronDown, Image as ImageIcon, Plus, Trash2, Upload, X } from 'lucide-react';
import { formatToman } from '../engine/money.ts';
import { toPersianDigits } from '../engine/persian.ts';
import { tradeById, type TradeSettingsSlice } from '../engine/trades.ts';
import type { Product, ProductTechnicalSpec, ProductVariant } from '../engine/types.ts';
import { prepareUploadImageDataUrl } from '../lib/imageUpload.ts';
import { guessCategory, marginOf, namesLike, percentFa, usedUnits } from '../lib/productDraft.ts';
import { DateInput } from './forms/DateInput.tsx';
import { MoneyInput } from './forms/MoneyInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { goToUnreadNumber } from './forms/TypedNumberInput.tsx';
import { useFormDialog } from './os/useFormDialog.tsx';

interface ProductFormModalProps {
  open: boolean;
  product?: Product | null;
  allProducts: Product[];
  /** The trade and the sections that are on decide the wording and whether batches are followed. */
  settings?: TradeSettingsSlice;
  onClose: () => void;
  onSave: (payload: Record<string, unknown>, existingProduct?: Product | null) => Promise<void>;
  /** Given to those who may bring in a whole list of goods at once. */
  onOpenBulkImport?: () => void;
}

const MEDICAL_CATEGORIES = [
  'سرنگ',
  'دستکش',
  'آنژیوکت',
  'گاز',
  'چسب',
  'ست سرم',
  'نیدل',
  'حفاظت فردی',
  'تجهیزات مصرفی',
  'عمومی',
];

/** What to fill in for each medical category. The values are examples shown in the empty fields, never stored. */
const SPEC_TEMPLATES: Record<string, ProductTechnicalSpec[]> = {
  سرنگ: [
    { key: 'حجم', value: '۵ سی‌سی' },
    { key: 'نوع سرسوزن', value: 'لوئرلاک (Luer-Lock)' },
    { key: 'استریل', value: 'استریل با گاز EO (تک‌بار مصرف)' },
    { key: 'استاندارد', value: 'ISO 7886 / مجوز IMED' },
  ],
  دستکش: [
    { key: 'جنس', value: 'نیتریل بدون پودر' },
    { key: 'سایز', value: 'متوسط (M)' },
    { key: 'ضخامت سرانگشت', value: '۰.۱۲ میلی‌متر' },
    { key: 'تعداد در بسته', value: '۱۰۰ عدد (۵۰ جفت)' },
  ],
  آنژیوکت: [
    { key: 'گیج', value: '۲۲G (آبی)' },
    { key: 'دبی جریان', value: '۳۶ میلی‌لیتر بر دقیقه' },
    { key: 'جنس کانولا', value: 'FEP رادیواپک' },
    { key: 'استریل', value: 'بسته‌بندی بلیستر استریل' },
  ],
  گاز: [
    { key: 'ابعاد', value: '۱۰ × ۱۰ سانتی‌متر' },
    { key: 'تعداد لایه', value: '۸ لایه' },
    { key: 'تراکم بافت', value: '۱۷ نخ (پنبه‌ای خالص)' },
    { key: 'وضعیت', value: 'استریل' },
  ],
  چسب: [
    { key: 'نوع', value: 'ضدحساسیت میکروپور / پارچه‌ای' },
    { key: 'عرض', value: '۲.۵ سانتی‌متر' },
    { key: 'طول رول', value: '۹.۱ متر' },
  ],
  'ست سرم': [
    { key: 'نوع محفظه', value: 'اتاقک شفاف با فیلتر ۱۵ میکرون' },
    { key: 'ضریب چکه‌سازی', value: '۲۰ قطره در میلی‌لیتر' },
    { key: 'طول شلنگ', value: '۱۵۰ سانتی‌متر' },
  ],
  نیدل: [
    { key: 'گیج', value: '۱۸G یا ۲۳G' },
    { key: 'طول سوزن', value: '۱.۵ اینچ' },
    { key: 'پوشش', value: 'سیلیکونی تیزشده سه‌پخ' },
  ],
  'حفاظت فردی': [
    { key: 'نوع لایه', value: 'ملت‌بلون ۳ لایه' },
    { key: 'سطح حفاظت', value: 'گرید پزشکی' },
  ],
};

const FIELD_CLASS = 'w-full mt-1 px-3 py-2.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-[var(--text-primary)]';
const LABEL_CLASS = 'block text-xs text-[var(--text-secondary)]';
const SECTION_CLASS = 'text-xs font-semibold text-[var(--text-secondary)]';

function TextField(props: {
  label: string; value: string; onChange: (value: string) => void; placeholder?: string; required?: boolean; list?: string; className?: string;
}) {
  return (
    <label className={`${LABEL_CLASS} ${props.className ?? ''}`}>
      {props.label}
      <input
        type="text"
        required={props.required}
        list={props.list}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        className={FIELD_CLASS}
      />
    </label>
  );
}

export function ProductFormModal({
  open,
  product,
  allProducts,
  settings = {},
  onClose,
  onSave,
  onOpenBulkImport,
}: ProductFormModalProps) {
  const isEdit = Boolean(product);
  const trade = tradeById(settings.trade?.id);
  const followsBatches = Boolean(settings.enabledModules?.includes('medical_supplies'));
  // A business from before trades existed is read as medical when it follows batches, as it was then.
  const medical = trade ? trade.group === 'health' : followsBatches;
  // The sheet asks the few things a product needs to be sold; the rest waits behind «بیشتر».
  const [moreOpen, setMoreOpen] = useState(false);
  const [unitChoices, setUnitChoices] = useState<string[]>([]);
  const [otherUnit, setOtherUnit] = useState(false);
  /** The product just saved with «ثبت و بعدی», until something new is written. */
  const [savedName, setSavedName] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  // Basic info
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [category, setCategory] = useState('');
  const [subCategory, setSubCategory] = useState('');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [sizeSpec, setSizeSpec] = useState('');
  const [colorSpec, setColorSpec] = useState('');

  // Units & Packaging
  const [unit, setUnit] = useState('عدد');
  const [purchaseUnit, setPurchaseUnit] = useState('');
  const [saleUnit, setSaleUnit] = useState('');
  const [unitsPerBox, setUnitsPerBox] = useState<number | null>(null);
  const [boxesPerCarton, setBoxesPerCarton] = useState<number | null>(null);
  const [packagingType, setPackagingType] = useState('');

  // Pricing & Inventory: null is "not typed"
  const [unitPriceRial, setUnitPriceRial] = useState<number | null>(null);
  const [wholesalePriceRial, setWholesalePriceRial] = useState<number | null>(null);
  const [institutionalPriceRial, setInstitutionalPriceRial] = useState<number | null>(null);
  const [vipPriceRial, setVipPriceRial] = useState<number | null>(null);
  const [costPriceRial, setCostPriceRial] = useState<number | null>(null);
  const [stockQty, setStockQty] = useState<number | null>(null);
  const [costUnknown, setCostUnknown] = useState(false);
  const [lotNumber, setLotNumber] = useState('');
  const [expiryDateIso, setExpiryDateIso] = useState('');
  const [minStockThreshold, setMinStockThreshold] = useState<number | null>(null);
  const [safetyStock, setSafetyStock] = useState<number | null>(null);
  const [reorderPoint, setReorderPoint] = useState<number | null>(null);
  const [leadTimeDays, setLeadTimeDays] = useState<number | null>(null);
  const [storageCondition, setStorageCondition] = useState('');
  const [storageLocation, setStorageLocation] = useState('');
  const [trackBatches, setTrackBatches] = useState(false);

  // Specs, Variants, Image & Relations
  const [imageDataUrl, setImageDataUrl] = useState<string>('');
  const [technicalSpecs, setTechnicalSpecs] = useState<ProductTechnicalSpec[]>([]);
  const [variants, setVariants] = useState<ProductVariant[]>([]);
  const [similarProductIds, setSimilarProductIds] = useState<string[]>([]);
  const [substituteProductIds, setSubstituteProductIds] = useState<string[]>([]);

  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const surface = materialise(useReducedMotion());
  const formRef = useRef<HTMLFormElement>(null);

  // Reset the form only when the modal opens or the edited record changes, never on a mere
  // identity change of `product` (a workspace refetch must not wipe what the user typed).
  const initializedKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!open) {
      initializedKeyRef.current = null;
      return;
    }
    const formKey = product?.id ?? '__new__';
    if (initializedKeyRef.current === formKey) return;
    initializedKeyRef.current = formKey;
    setError(null);
    setMoreOpen(false);
    setSavedName(null);
    setOtherUnit(false);
    // Read once as the sheet opens: the choices do not move under the hand while goods are being added.
    setUnitChoices(usedUnits(allProducts, product?.unit));
    // A new product opens empty; what the form knows comes from the product being edited, and from nowhere else.
    setName(product?.name ?? '');
    setSku(product?.sku ?? '');
    setBarcode(product?.barcode ?? '');
    setCategory(product?.category ?? '');
    setSubCategory(product?.subCategory ?? '');
    setBrand(product?.brand ?? '');
    setModel(product?.model ?? '');
    setSizeSpec(product?.sizeSpec ?? '');
    setColorSpec(product?.colorSpec ?? '');
    setUnit(product?.unit || 'عدد');
    setPurchaseUnit(product?.purchaseUnit ?? '');
    setSaleUnit(product?.saleUnit ?? '');
    setUnitsPerBox(product?.unitsPerBox || null);
    setBoxesPerCarton(product?.boxesPerCarton || null);
    setPackagingType(product?.packagingType ?? '');
    setUnitPriceRial(product?.unitPriceRial ?? null);
    setWholesalePriceRial(product?.wholesalePriceRial || null);
    setInstitutionalPriceRial(product?.institutionalPriceRial || null);
    setVipPriceRial(product?.vipPriceRial || null);
    setCostPriceRial(product?.costPriceRial ?? null);
    setStockQty(null);
    setCostUnknown(false);
    setLotNumber('');
    setExpiryDateIso('');
    setMinStockThreshold(product?.minStockThreshold ?? null);
    setSafetyStock(product?.safetyStock ?? null);
    setReorderPoint(product?.reorderPoint ?? null);
    setLeadTimeDays(product?.leadTimeDays ?? null);
    setStorageCondition(product?.storageCondition ?? '');
    setStorageLocation(product?.storageLocation ?? '');
    setTrackBatches(product ? Boolean(product.trackBatches) : followsBatches);
    setImageDataUrl(product?.imageDataUrl ?? '');
    setTechnicalSpecs(product?.technicalSpecs ?? []);
    setVariants(product?.variants ?? []);
    setSimilarProductIds(product?.similarProductIds ?? []);
    setSubstituteProductIds(product?.substituteProductIds ?? []);
  }, [open, product, followsBatches]);

  const { dialogProps, requestClose, leaveQuestion } = useFormDialog({ open, panelRef: formRef, onClose, busy, kept: savedName !== null });

  if (!open) return null;

  const handleImageSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    try {
      const dataUrl = await prepareUploadImageDataUrl(file, { maxDimension: 1200, quality: 0.85 });
      setImageDataUrl(dataUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خواندن فایل تصویر ناموفق بود.');
    } finally {
      e.target.value = '';
    }
  };

  const toggleProductRelation = (id: string, list: string[], setter: (next: string[]) => void) => {
    if (list.includes(id)) {
      setter(list.filter((x) => x !== id));
    } else {
      setter([...list, id]);
    }
  };

  /** `andNext`: the sheet stays open for the next product and keeps what a run of goods shares. */
  const save = async (andNext: boolean) => {
    if (busy || goToUnreadNumber(formRef.current)) return;
    if (name.trim().length < 2) {
      setError('نام کالا حداقل باید ۲ کاراکتر باشد.');
      return;
    }
    const opening = isEdit ? 0 : stockQty ?? 0;
    const missing =
      opening > 0 && !costPriceRial && !costUnknown
        ? 'برای موجودی اولیه، بهای خرید هر واحد را بنویسید یا «بهای آن را نمی‌دانم» را انتخاب کنید.'
        : opening > 0 && trackBatches && (!lotNumber.trim() || !expiryDateIso)
          ? 'این کالا با بچ نگهداری می‌شود؛ شماره لات و تاریخ انقضا را برای موجودی اولیه وارد کنید.'
          : null;
    if (missing) {
      setError(missing);
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const payload: Record<string, unknown> = {
        name: name.trim(),
        sku: sku.trim() || undefined,
        barcode: barcode.trim() || undefined,
        category: category.trim() || undefined,
        subCategory: subCategory.trim() || undefined,
        brand: brand.trim() || undefined,
        model: model.trim() || undefined,
        sizeSpec: sizeSpec.trim() || undefined,
        colorSpec: colorSpec.trim() || undefined,
        unit: unit.trim() || 'عدد',
        purchaseUnit: purchaseUnit.trim() || undefined,
        saleUnit: saleUnit.trim() || undefined,
        unitsPerBox,
        boxesPerCarton,
        packagingType: packagingType.trim() || undefined,
        unitPriceRial: unitPriceRial ?? 0,
        wholesalePriceRial,
        institutionalPriceRial,
        vipPriceRial,
        // The stored cost may hold part of a toman; it is sent only when a person changed it.
        costPriceRial: isEdit && costPriceRial === product?.costPriceRial ? undefined : costPriceRial ?? 0,
        minStockThreshold: minStockThreshold ?? 0,
        safetyStock,
        reorderPoint,
        leadTimeDays,
        storageCondition: storageCondition.trim() || undefined,
        storageLocation: storageLocation.trim() || undefined,
        trackBatches,
        imageDataUrl: imageDataUrl || null,
        technicalSpecs: technicalSpecs.filter((s) => s.key.trim() && s.value.trim()),
        variants: variants.filter((v) => v.label.trim()),
        similarProductIds,
        substituteProductIds,
      };
      if (!isEdit) {
        payload.stockQty = opening;
        if (opening > 0 && !costPriceRial) payload.costUnknown = true;
        if (opening > 0 && trackBatches) Object.assign(payload, { lotNumber: lotNumber.trim(), expiryDateIso });
      } else if (product?.version !== undefined) {
        payload.expectedVersion = product.version;
      }

      await onSave(payload, product);
      if (!andNext) {
        onClose();
        return;
      }
      // What differs from one product to the next is emptied; the unit, the category, the brand and the packing stay.
      setSavedName(name.trim());
      setName('');
      setSku('');
      setBarcode('');
      setModel('');
      setSizeSpec('');
      setColorSpec('');
      for (const clear of [setUnitPriceRial, setWholesalePriceRial, setInstitutionalPriceRial, setVipPriceRial, setCostPriceRial, setStockQty]) clear(null);
      for (const clear of [setUnitsPerBox, setBoxesPerCarton, setMinStockThreshold, setSafetyStock, setReorderPoint, setLeadTimeDays]) clear(null);
      setCostUnknown(false);
      setLotNumber('');
      setExpiryDateIso('');
      setImageDataUrl('');
      setTechnicalSpecs([]);
      setVariants([]);
      setSimilarProductIds([]);
      setSubstituteProductIds([]);
      nameRef.current?.focus();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'خطا در ذخیره اطلاعات کالا');
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void save(false);
  };

  const otherProducts = allProducts.filter((p) => p.id !== product?.id);
  const shownUnit = unit.trim() || 'عدد';
  const like = namesLike(name, allProducts, product?.id);
  const categoryGuess = category.trim() ? null : guessCategory(name, otherProducts);
  const margin = marginOf(unitPriceRial, costPriceRial);
  const canSave = !busy && name.trim().length >= 2;
  const chooseUnit = (next: string | null) => {
    setOtherUnit(next === null);
    setUnit(next ?? '');
  };
  const upbNum = unitsPerBox ?? 0;
  const bpcNum = boxesPerCarton ?? 0;
  const knownCategories = [
    ...new Set([...(medical ? MEDICAL_CATEGORIES : []), ...allProducts.map((p) => p.category ?? '')].filter(Boolean)),
  ];
  const template = medical ? SPEC_TEMPLATES[category.trim()] : undefined;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div onClick={requestClose} className="overlay-scrim scrim-blur fixed inset-0 bg-black/45 backdrop-blur-xs" />
      <motion.form
        ref={formRef}
        {...dialogProps}
        aria-labelledby="product-title"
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
        className="relative z-10 w-full max-w-2xl frosted-surface border border-[var(--border-hairline)] sm:rounded-3xl rounded-t-3xl p-5 max-h-[90vh] overflow-y-auto space-y-4"
      >
        {/* Header */}
        <div className="flex items-center justify-between pb-3 border-b border-[var(--border-hairline)]">
          <div>
            <h2 id="product-title" className="text-lg font-bold">
              {isEdit ? `ویرایش کالا: ${product?.name}` : 'کالای جدید'}
            </h2>
            <p className="text-xs text-[var(--text-secondary)] mt-0.5">
              {isEdit ? 'هر چه عوض کنید ذخیره می‌شود.' : 'نام کافی است؛ بقیه را هر وقت خواستید کامل کنید.'}
            </p>
            {/* Offered before anything is typed, so going there loses nothing. */}
            {!isEdit && onOpenBulkImport && savedName === null && name.trim() === '' && (
              <button type="button" onClick={onOpenBulkImport} className="mt-1 min-h-[32px] text-xs font-medium text-[var(--brand-primary)] cursor-pointer">
                فهرست قیمت دارید؟ همه را یک‌جا از فهرست وارد کنید
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={requestClose}
            aria-label="بستن"
            className="w-11 h-11 sm:w-9 sm:h-9 rounded-full hover:bg-[var(--bg-surface-muted)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {savedName !== null && (
          <p aria-live="polite" className="p-3 rounded-xl bg-[var(--bg-surface-muted)] text-xs text-[var(--status-success)]">
            «{savedName}» ثبت شد. کالای بعدی را بنویسید.
          </p>
        )}

        {error && (
          <div role="alert" className="p-3 rounded-xl bg-red-500/10 text-[var(--status-danger)] text-xs flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {/* What a product needs to be sold */}
        <div className="space-y-3 text-xs sm:text-sm">
          <label className={LABEL_CLASS}>
            نام کالا *
            <input
              ref={nameRef}
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={medical ? 'مثلاً آنژیوکت آبی گیج ۲۲ استریل (بسته ۵۰ عددی)' : 'همان‌طور که روی فاکتور می‌آید'}
              className={`${FIELD_CLASS} text-base`}
            />
          </label>
          {(like.same || like.alike.length > 0) && (
            <p role="status" className="text-xs leading-relaxed text-[var(--status-warning)]">
              {like.same
                ? `کالایی با همین نام هست (کد ${like.same.sku}). اگر همان است، دوباره ثبتش نکنید.`
                : `شبیه این در فهرست هست: ${like.alike.map((g) => g.name).join('، ')}`}
            </p>
          )}

          <div>
            <div className={LABEL_CLASS}>واحد</div>
            <div className="mt-1 flex flex-wrap items-center gap-1.5">
              <div role="radiogroup" aria-label="واحد" className="flex flex-wrap items-center gap-1.5">
                {[...unitChoices, null].map((choice) => {
                  const chosen = choice === null ? otherUnit : !otherUnit && unit === choice;
                  return (
                    <button
                      key={choice ?? '__other__'}
                      type="button"
                      role="radio"
                      aria-checked={chosen}
                      onClick={() => chooseUnit(choice)}
                      className={`min-h-[44px] sm:min-h-[36px] px-3.5 rounded-full text-xs font-medium border transition-colors cursor-pointer ${
                        chosen
                          ? 'bg-[var(--brand-primary)] border-transparent text-white'
                          : 'bg-[var(--bg-canvas)] border-[var(--border-hairline)] text-[var(--text-secondary)]'
                      }`}
                    >
                      {choice ?? 'واحد دیگر'}
                    </button>
                  );
                })}
              </div>
              {otherUnit && (
                <input
                  type="text"
                  aria-label="واحد دیگر"
                  autoFocus
                  value={unit}
                  onChange={(e) => setUnit(e.target.value)}
                  placeholder="مثلاً شاخه"
                  className="w-32 min-h-[44px] sm:min-h-[36px] px-3 rounded-full bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs text-[var(--text-primary)]"
                />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <MoneyInput label="قیمت فروش" valueRial={unitPriceRial} onChange={setUnitPriceRial} />
            <MoneyInput label="بهای خرید" valueRial={costPriceRial} onChange={setCostPriceRial} />
          </div>
          {margin && (
            <p className={`text-xs tabular-nums ${margin.perUnitRial < 0 ? 'text-[var(--status-warning)]' : 'text-[var(--text-secondary)]'}`}>
              {margin.perUnitRial < 0
                ? `قیمت فروش از بهای خرید کمتر است: هر ${shownUnit} ${formatToman(Math.round(-margin.perUnitRial))} زیان.`
                : `سود هر ${shownUnit} ${formatToman(Math.round(margin.perUnitRial))} (${percentFa(margin.percent)})`}
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <TextField label="دسته" value={category} onChange={setCategory} list="product-categories" placeholder="از فهرست انتخاب کنید یا بنویسید" />
              <datalist id="product-categories">
                {knownCategories.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {categoryGuess && (
                <button
                  type="button"
                  onClick={() => setCategory(categoryGuess)}
                  className="mt-1.5 min-h-[44px] sm:min-h-0 text-xs font-medium text-[var(--brand-primary)] hover:underline cursor-pointer"
                >
                  دسته: {categoryGuess}
                </button>
              )}
            </div>
            {!isEdit && (
              <QuantityInput label="موجودی اولیه" value={stockQty} onChange={setStockQty} placeholder="اگر اکنون ندارید، خالی بماند" />
            )}
          </div>

          {!isEdit && (stockQty ?? 0) > 0 && (
            <div className="p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] space-y-3 text-xs">
              <p className="leading-relaxed">
                موجودی اولیه با بهای خرید هر واحد آن در حساب‌ها ثبت می‌شود و از انبار اصلی قابل فروش است.
              </p>
              {!costPriceRial && (
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={costUnknown}
                    onChange={(e) => setCostUnknown(e.target.checked)}
                    className="w-4 h-4 accent-[var(--brand-primary)]"
                  />
                  <span>بهای آن را نمی‌دانم</span>
                </label>
              )}
              {!costPriceRial && costUnknown && (
                <p className="text-[var(--status-warning)]">ارزش این موجودی صفر ثبت می‌شود و سود فروش آن بیشتر از واقع دیده خواهد شد.</p>
              )}
              {trackBatches && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <TextField label="شماره لات" value={lotNumber} onChange={setLotNumber} />
                  <DateInput label="تاریخ انقضا" value={expiryDateIso} onChange={setExpiryDateIso} labelClassName={LABEL_CLASS} className={FIELD_CLASS} />
                </div>
              )}
            </div>
          )}
        </div>

        {/* Everything else, one click away and named, so nobody has to open it to know what is there */}
        <button
          type="button"
          aria-expanded={moreOpen}
          // A number that could not be read would be lost with its field, so it is settled first.
          onClick={() => (moreOpen && goToUnreadNumber(formRef.current)) || setMoreOpen(!moreOpen)}
          className="w-full min-h-[44px] px-3.5 py-2.5 rounded-2xl bg-[var(--bg-surface-muted)] flex items-center justify-between gap-3 text-start cursor-pointer"
        >
          <span className="text-xs leading-relaxed">
            <span className="font-semibold text-[var(--text-primary)]">بیشتر</span>
            <span className="text-[var(--text-secondary)]">
              {' '}
              (کد و بارکد، برند، بسته‌بندی، قیمت عمده، نقطهٔ سفارش، تصویر)
            </span>
          </span>
          <ChevronDown className={`w-4 h-4 shrink-0 text-[var(--text-secondary)] transition-transform ${moreOpen ? 'rotate-180' : ''}`} />
        </button>

        {moreOpen && (
          <div className="space-y-3 text-xs sm:text-sm">
            <h3 className={SECTION_CLASS}>کد، بارکد و برند</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <TextField label="کد کالا" value={sku} onChange={setSku} placeholder="خالی بماند، خودکار داده می‌شود" />
              <TextField label="بارکد" value={barcode} onChange={setBarcode} />
              <TextField label="زیرگروه" value={subCategory} onChange={setSubCategory} placeholder={medical ? 'مثلاً کاتتر وریدی / پانسمان' : undefined} />
              <TextField label="برند / سازنده" value={brand} onChange={setBrand} />
              <TextField label="مدل" value={model} onChange={setModel} placeholder={medical ? 'مثلاً لوئرلاک / بدون پودر' : undefined} />
              <TextField
                label={medical ? 'سایز / گیج / ابعاد' : 'سایز / ابعاد'}
                value={sizeSpec}
                onChange={setSizeSpec}
                placeholder={medical ? 'مثلاً سایز M یا ۲۲G' : undefined}
              />
              <TextField label="رنگ" value={colorSpec} onChange={setColorSpec} />
            </div>
          </div>
        )}

        {/* Units and packing */}
        {moreOpen && (
          <div className="space-y-3 text-xs sm:text-sm pt-3 border-t border-[var(--border-hairline)]">
            <h3 className={SECTION_CLASS}>واحدها و بسته‌بندی</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <TextField label="واحد خرید (تأمین)" value={purchaseUnit} onChange={setPurchaseUnit} placeholder="مثلاً کارتن" />
              <TextField label="واحد فروش" value={saleUnit} onChange={setSaleUnit} placeholder="مثلاً بسته" />
              <QuantityInput label="تعداد عدد در هر بسته/جعبه" value={unitsPerBox} onChange={setUnitsPerBox} />
              <QuantityInput label="تعداد بسته در هر کارتن" value={boxesPerCarton} onChange={setBoxesPerCarton} />
              <TextField
                label="نوع بسته‌بندی"
                value={packagingType}
                onChange={setPackagingType}
                placeholder={medical ? 'بلیستر استریل / وکیوم' : 'مثلاً شیشه‌ای / کیسه‌ای'}
              />
            </div>

            {(upbNum > 0 || bpcNum > 0) && (
              <div className="p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-xs tabular-nums">
                ضریب تبدیل: {bpcNum > 0 ? `هر ${purchaseUnit || 'کارتن'} = ${toPersianDigits(bpcNum)} ${shownUnit}` : ''}
                {upbNum > 0 ? `${bpcNum > 0 ? '، ' : ''}هر ${shownUnit} = ${toPersianDigits(upbNum)} عدد` : ''}
                {upbNum > 0 && bpcNum > 0 ? `، جمع هر ${purchaseUnit || 'کارتن'} = ${toPersianDigits(upbNum * bpcNum)} عدد` : ''}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <TextField label="محل نگهداری / قفسه انبار" value={storageLocation} onChange={setStorageLocation} placeholder="مثلاً راهرو ۲ - قفسه B3" />
              <TextField
                label="شرایط نگهداری"
                value={storageCondition}
                onChange={setStorageCondition}
                placeholder={medical ? 'خشک و خنک (۱۵ تا ۲۵ درجه)' : undefined}
              />
            </div>

            {(followsBatches || trackBatches) && (
              <label className="flex items-center gap-2 pt-1 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={trackBatches}
                  onChange={(e) => setTrackBatches(e.target.checked)}
                  className="w-4 h-4 accent-[var(--brand-primary)]"
                />
                <span>شماره لات و تاریخ انقضای این کالا دنبال شود و آنچه زودتر منقضی می‌شود زودتر فروخته شود</span>
              </label>
            )}
          </div>
        )}

        {/* Other prices and reorder levels */}
        {moreOpen && (
          <div className="space-y-3 text-xs sm:text-sm pt-3 border-t border-[var(--border-hairline)]">
            <h3 className={SECTION_CLASS}>قیمت‌های دیگر و نقطهٔ سفارش</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <MoneyInput label="قیمت عمده / همکار" valueRial={wholesalePriceRial} onChange={setWholesalePriceRial} placeholder="اختیاری" />
              <MoneyInput
                label={medical ? 'قیمت بیمارستانی / سازمانی' : 'قیمت سازمانی'}
                valueRial={institutionalPriceRial}
                onChange={setInstitutionalPriceRial}
                placeholder="اختیاری"
              />
              <MoneyInput label="قیمت مشتری ویژه" valueRial={vipPriceRial} onChange={setVipPriceRial} placeholder="اختیاری" />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <QuantityInput label="حداقل هشدار" value={minStockThreshold} onChange={setMinStockThreshold} />
              <QuantityInput label="ذخیره احتیاطی" value={safetyStock} onChange={setSafetyStock} />
              <QuantityInput label="نقطه سفارش مجدد" value={reorderPoint} onChange={setReorderPoint} />
              <QuantityInput label="زمان تأمین" unit="روز" value={leadTimeDays} onChange={setLeadTimeDays} />
            </div>
          </div>
        )}

        {/* Picture, details, variants and related goods */}
        {moreOpen && (
          <div className="space-y-4 text-xs pt-3 border-t border-[var(--border-hairline)]">
            <h3 className={SECTION_CLASS}>تصویر، مشخصات و کالاهای مرتبط</h3>
            {/* Image uploader */}
            <div className="p-3 rounded-2xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                {imageDataUrl ? (
                  <img
                    src={imageDataUrl}
                    alt={name || 'تصویر کالا'}
                    className="w-14 h-14 rounded-xl object-cover border border-[var(--border-hairline)]"
                  />
                ) : (
                  <div className="w-14 h-14 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] flex items-center justify-center text-[var(--text-secondary)]">
                    <ImageIcon className="w-5 h-5" />
                  </div>
                )}
                <div>
                  <div className="font-semibold">تصویر کالا</div>
                  <div className="text-[var(--text-secondary)] mt-0.5">فرمت JPG، PNG یا WebP (حداکثر ۲ مگابایت)</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <label className="px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-hairline)] font-medium inline-flex items-center gap-1.5 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>انتخاب تصویر</span>
                  <input type="file" accept="image/*,.heic,.heif" onChange={handleImageSelect} className="hidden" />
                </label>
                {imageDataUrl && (
                  <button
                    type="button"
                    onClick={() => setImageDataUrl('')}
                    className="px-2.5 py-2 rounded-xl text-[var(--status-danger)] hover:bg-red-500/10 cursor-pointer"
                  >
                    حذف
                  </button>
                )}
              </div>
            </div>

            {/* Technical Specs editor */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text-secondary)]">مشخصات فنی</span>
                <div className="flex items-center gap-2">
                  {template && (
                    <button
                      type="button"
                      onClick={() =>
                        setTechnicalSpecs([
                          ...technicalSpecs,
                          ...template.filter((t) => !technicalSpecs.some((s) => s.key === t.key)).map((t) => ({ key: t.key, value: '' })),
                        ])
                      }
                      className="text-[var(--brand-gold)] hover:underline cursor-pointer"
                    >
                      الگوی {category.trim()}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setTechnicalSpecs([...technicalSpecs, { key: '', value: '' }])}
                    className="text-[var(--brand-primary)] font-medium inline-flex items-center gap-1 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>افزودن ویژگی</span>
                  </button>
                </div>
              </div>
              {technicalSpecs.map((sp, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={sp.key}
                    onChange={(e) => {
                      const next = [...technicalSpecs];
                      next[idx] = { ...sp, key: e.target.value };
                      setTechnicalSpecs(next);
                    }}
                    aria-label="عنوان ویژگی"
                    placeholder="عنوان (مثلاً جنس)"
                    className="w-1/3 px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                  <input
                    type="text"
                    value={sp.value}
                    onChange={(e) => {
                      const next = [...technicalSpecs];
                      next[idx] = { ...sp, value: e.target.value };
                      setTechnicalSpecs(next);
                    }}
                    aria-label="مقدار ویژگی"
                    placeholder={template?.find((t) => t.key === sp.key)?.value ?? 'مقدار'}
                    className="flex-1 px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                  <button
                    type="button"
                    onClick={() => setTechnicalSpecs(technicalSpecs.filter((_, i) => i !== idx))}
                    aria-label="حذف ویژگی"
                    className="p-1.5 text-[var(--status-danger)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {/* Variants editor */}
            <div className="space-y-2 pt-2 border-t border-[var(--border-hairline)]">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text-secondary)]">تنوع سایز / رنگ</span>
                <button
                  type="button"
                  onClick={() =>
                    setVariants([
                      ...variants,
                      { id: `var_${Date.now()}_${variants.length}`, label: '', size: '', color: '' },
                    ])
                  }
                  className="text-[var(--brand-primary)] font-medium inline-flex items-center gap-1 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>افزودن تنوع</span>
                </button>
              </div>
              {variants.map((v, idx) => (
                <div key={v.id} className="grid grid-cols-1 sm:grid-cols-4 gap-1.5 items-center">
                  <input
                    type="text"
                    value={v.label}
                    onChange={(e) => {
                      const next = [...variants];
                      next[idx] = { ...v, label: e.target.value };
                      setVariants(next);
                    }}
                    aria-label="عنوان تنوع"
                    placeholder="عنوان (مثلاً سایز L)"
                    className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                  <input
                    type="text"
                    value={v.size ?? ''}
                    onChange={(e) => {
                      const next = [...variants];
                      next[idx] = { ...v, size: e.target.value };
                      setVariants(next);
                    }}
                    aria-label="سایز تنوع"
                    placeholder="سایز"
                    className="px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                  />
                  <div>
                    <MoneyInput
                      ariaLabel="قیمت تفاوتی"
                      valueRial={v.priceRial ?? null}
                      onChange={(rial) => setVariants(variants.map((x, i) => (i === idx ? { ...x, priceRial: rial ?? undefined } : x)))}
                      placeholder="قیمت تفاوتی (تومان)"
                      className="w-full px-2.5 py-1.5 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setVariants(variants.filter((_, i) => i !== idx))}
                    aria-label="حذف تنوع"
                    className="justify-self-start p-1.5 text-[var(--status-danger)] cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>

            {/* Similar & Substitute products */}
            {otherProducts.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-hairline)]">
                <div className="space-y-1.5">
                  <div className="font-semibold text-[var(--text-secondary)]">کالاهای مشابه</div>
                  <div className="max-h-28 overflow-y-auto space-y-1 p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                    {otherProducts.map((op) => (
                      <label key={op.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={similarProductIds.includes(op.id)}
                          onChange={() => toggleProductRelation(op.id, similarProductIds, setSimilarProductIds)}
                        />
                        <span className="truncate">{op.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <div className="space-y-1.5">
                  <div className="font-semibold text-[var(--text-secondary)]">کالاهای جایگزین (در زمان کسری)</div>
                  <div className="max-h-28 overflow-y-auto space-y-1 p-2 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)]">
                    {otherProducts.map((op) => (
                      <label key={op.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={substituteProductIds.includes(op.id)}
                          onChange={() => toggleProductRelation(op.id, substituteProductIds, setSubstituteProductIds)}
                        />
                        <span className="truncate">{op.name}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-end gap-2.5 pt-3 border-t border-[var(--border-hairline)]">
          <button
            type="button"
            onClick={requestClose}
            className="min-h-[44px] px-4 rounded-full bg-[var(--bg-surface-muted)] text-xs font-medium cursor-pointer"
          >
            {savedName !== null ? 'پایان' : 'انصراف'}
          </button>
          {!isEdit && (
            <button
              type="button"
              disabled={!canSave}
              onClick={() => void save(true)}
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
            {busy ? 'در حال ذخیره...' : isEdit ? 'ذخیره تغییرات' : 'ثبت کالا'}
          </button>
        </div>
      </motion.form>
      {leaveQuestion}
    </div>
  );
}
