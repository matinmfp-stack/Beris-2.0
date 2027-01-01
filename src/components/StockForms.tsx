import { useMemo, useState } from 'react';
import { todayIsoDate } from '../engine/jalali.ts';
import { isService } from '../engine/inventory.ts';
import type { Product } from '../engine/types.ts';
import { useI18n } from '../i18n/index.tsx';
import { mutateApiJson } from '../lib/apiClient.ts';
import type { WorkspaceSnapshot } from '../types/workspace.ts';
import { useAsyncAction } from './enterprise/useAsyncAction.ts';
import { DateInput } from './forms/DateInput.tsx';
import { QuantityInput } from './forms/QuantityInput.tsx';
import { productOption, SearchSelect } from './forms/SearchSelect.tsx';
import { fieldClass, Labeled, LabeledForm } from './LabeledForm.tsx';

interface StockFormProps {
  workspace: WorkspaceSnapshot;
  token: string;
  /** What was done, in words; the lists are then read again. */
  onSaved: (message: string) => Promise<void>;
}

function ProductSelect({ products, value, onChange }: { products: Product[]; value: string; onChange: (id: string) => void }) {
  const { t } = useI18n();
  const options = useMemo(() => products.map(productOption), [products]);
  return (
    <Labeled label={t('کالا', 'Product')}>
      <SearchSelect ariaLabel={t('کالا', 'Product')} options={options} value={value} onChange={onChange} placeholder={t('انتخاب کنید', 'Choose')} className={fieldClass} />
    </Labeled>
  );
}

function WarehouseSelect({ label, warehouses, value, onChange }: { label: string; warehouses: ReadonlyArray<{ id: string; name: string }>; value: string; onChange: (id: string) => void }) {
  const { t } = useI18n();
  return (
    <Labeled label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={fieldClass}>
        {warehouses.length !== 1 && <option value="">{t('انتخاب کنید', 'Choose')}</option>}
        {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
    </Labeled>
  );
}

/** With one warehouse there is nothing to choose. */
const onlyOne = (warehouses: WorkspaceSnapshot['warehouses']) => (warehouses.length === 1 ? warehouses[0].id : '');

/** A lot that arrives, or the lot of goods that are already in stock. Nothing is chosen for the person (STK-35). */
export function LotForm({ workspace, token, onSaved }: StockFormProps) {
  const { t } = useI18n();
  const { run, isBusy } = useAsyncAction();
  const empty = { productId: '', warehouseId: onlyOne(workspace.warehouses), lot: '', expiry: '', existing: false };
  const [form, setForm] = useState(empty);
  const [qty, setQty] = useState<number | null>(null);
  const edit = (patch: Partial<typeof empty>) => setForm((was) => ({ ...was, ...patch }));
  const goods = useMemo(() => workspace.products.filter((p) => !isService(p)), [workspace.products]);

  return (
    <LabeledForm
      name={t('ثبت بچ', 'Receive a lot')}
      submitLabel={t('ثبت بچ', 'Receive')}
      busy={isBusy('lot')}
      className="soft-card p-5 space-y-3 text-xs"
      onSubmit={() => {
        if (!form.productId) return t('کالا را انتخاب کنید.', 'Choose the product.');
        if (!form.warehouseId) return t('انبار را انتخاب کنید.', 'Choose the warehouse.');
        if (!form.lot.trim()) return t('شماره لات را بنویسید.', 'Write the lot number.');
        if (!form.expiry) return t('تاریخ انقضا را بنویسید.', 'Write the expiry date.');
        if (!form.existing && form.expiry < todayIsoDate()) {
          return t(
            'تاریخ انقضای این کالا گذشته است و به انبار وارد نمی‌شود. اگر از قبل در انبار است، گزینهٔ پایین را بزنید.',
            'These goods are out of date and are not received. If they are already in stock, tick the box below.'
          );
        }
        if (!qty) return t('تعداد را بنویسید.', 'Write the quantity.');
        return run('lot', async (idempotencyKey) => {
          await mutateApiJson({
            url: '/api/inventory/batches', method: 'POST', token, idempotencyKey,
            body: {
              productId: form.productId, warehouseId: form.warehouseId, lotNumber: form.lot.trim(),
              expiryDateIso: form.expiry, qty, existingStock: form.existing,
            },
          });
          setForm({ ...empty, warehouseId: form.warehouseId });
          setQty(null);
          await onSaved(t('بچ با شماره لات و تاریخ انقضا ثبت شد.', 'The lot is recorded with its expiry date.'));
        });
      }}
    >
      <h2 className="text-sm font-bold">{t('ثبت بچ / لات جدید و تاریخ انقضا', 'Receive New Batch / Lot')}</h2>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-start">
        <ProductSelect products={goods} value={form.productId} onChange={(productId) => edit({ productId })} />
        <WarehouseSelect label={t('انبار', 'Warehouse')} warehouses={workspace.warehouses} value={form.warehouseId} onChange={(warehouseId) => edit({ warehouseId })} />
        <Labeled label={t('شماره لات', 'Lot number')}>
          <input type="text" value={form.lot} onChange={(e) => edit({ lot: e.target.value })} placeholder={t('مثلاً LOT-2605', 'e.g. LOT-2605')} className={fieldClass} />
        </Labeled>
        <DateInput label={t('تاریخ انقضا', 'Expiry date')} value={form.expiry} onChange={(expiry) => edit({ expiry })} className={fieldClass} />
        <QuantityInput label={t('تعداد', 'Quantity')} value={qty} onChange={setQty} min={1} className={`${fieldClass} mt-1`} />
      </div>
      <label className="flex items-center gap-2 text-[var(--text-secondary)] cursor-pointer">
        <input type="checkbox" checked={form.existing} onChange={(e) => edit({ existing: e.target.checked })} />
        {t(
          'این کالا از قبل در انبار است و فقط شماره لات ندارد (موجودی اضافه نمی‌شود)',
          'These goods are already in stock and only lack a lot (stock is not increased)'
        )}
      </label>
    </LabeledForm>
  );
}

/** Moves goods from one warehouse to another at once, so it starts empty and says what each warehouse holds (STK-27). */
export function TransferForm({ workspace, token, onSaved }: StockFormProps) {
  const { t, formatNum } = useI18n();
  const { run, isBusy } = useAsyncAction();
  const empty = { productId: '', from: onlyOne(workspace.warehouses), to: '' };
  const [form, setForm] = useState(empty);
  const [qty, setQty] = useState<number | null>(null);
  const edit = (patch: Partial<typeof empty>) => setForm((was) => ({ ...was, ...patch }));
  const goods = useMemo(() => workspace.products.filter((p) => !isService(p)), [workspace.products]);
  const product = goods.find((p) => p.id === form.productId);
  // A keeper may send goods to a warehouse that is not theirs; only the source has to be (STK-26).
  const targets = workspace.transferTargets ?? workspace.warehouses;
  const nameOf = (id: string) => targets.find((w) => w.id === id)?.name ?? '';
  const held = product && form.from && workspace.warehouseStock
    ? (workspace.warehouseStock.find((s) => s.productId === product.id && s.warehouseId === form.from)?.qty ?? 0)
    : null;

  return (
    <LabeledForm
      name={t('انتقال موجودی بین انبارها', 'Transfer between warehouses')}
      submitLabel={t('ثبت انتقال', 'Record Transfer')}
      busy={isBusy('transfer')}
      className="soft-card p-5 space-y-3 text-xs"
      onSubmit={() => {
        if (!product) return t('کالا را انتخاب کنید.', 'Choose the product.');
        if (!form.from || !form.to) return t('انبار مبدأ و مقصد را انتخاب کنید.', 'Choose both warehouses.');
        if (form.from === form.to) return t('انبار مبدأ و مقصد یکی است.', 'Both warehouses are the same.');
        if (!qty) return t('تعداد را بنویسید.', 'Write the quantity.');
        return run('transfer', async (idempotencyKey) => {
          await mutateApiJson({
            url: '/api/inventory/transfer', method: 'POST', token, idempotencyKey,
            body: { productId: product.id, fromWarehouseId: form.from, toWarehouseId: form.to, qty },
          });
          setForm({ ...empty, from: form.from });
          setQty(null);
          await onSaved(t(
            `${formatNum(qty)} ${product.unit} «${product.name}» از ${nameOf(form.from)} به ${nameOf(form.to)} رفت.`,
            `${qty} ${product.unit} of ${product.name} moved from ${nameOf(form.from)} to ${nameOf(form.to)}.`
          ));
        });
      }}
    >
      <h2 className="text-sm font-bold">{t('انتقال موجودی بین انبارها', 'Transfer Between Warehouses')}</h2>
      <ProductSelect products={goods} value={form.productId} onChange={(productId) => edit({ productId })} />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-start">
        <WarehouseSelect label={t('از انبار', 'From')} warehouses={workspace.warehouses} value={form.from} onChange={(from) => edit({ from })} />
        <WarehouseSelect label={t('به انبار', 'To')} warehouses={targets} value={form.to} onChange={(to) => edit({ to })} />
      </div>
      <QuantityInput label={t('تعداد', 'Quantity')} value={qty} onChange={setQty} min={1} className={`${fieldClass} mt-1`} />
      {held !== null && product && (
        <p role="status" className={qty !== null && qty > held ? 'text-[var(--status-warning)]' : 'text-[var(--text-secondary)]'}>
          {t(`موجودی ${nameOf(form.from)}: ${formatNum(held)} ${product.unit}`, `In ${nameOf(form.from)}: ${held} ${product.unit}`)}
        </p>
      )}
    </LabeledForm>
  );
}
