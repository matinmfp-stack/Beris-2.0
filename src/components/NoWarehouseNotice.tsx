import { PackageX } from 'lucide-react';
import { WAREHOUSE_ROLES } from '../engine/policies.ts';
import { useI18n } from '../i18n/index.tsx';
import type { WorkspaceSnapshot } from '../types/workspace.ts';

/** Empty pages say nothing of the reason: this person has no warehouse yet, and only the owner can give one (STK-34). */
export function NoWarehouseNotice({ workspace }: { workspace: WorkspaceSnapshot }) {
  const { t } = useI18n();
  const auth = workspace.authContext;
  if (!auth || auth.isOwnerOrAdmin || !WAREHOUSE_ROLES.has(auth.effectiveRoleId) || auth.activeRoles.includes('accountant')) return null;
  if (workspace.warehouses.length > 0) return null;
  return (
    <p role="status" className="mb-4 rounded-2xl border border-[var(--status-warning)]/40 bg-[var(--status-warning)]/10 px-4 py-3 text-xs leading-relaxed text-[var(--status-warning)] flex items-start gap-2">
      <PackageX className="w-4 h-4 shrink-0 mt-0.5" />
      <span>
        {t(
          'هنوز انباری برای شما تعیین نشده است؛ برای همین موجودی کالا را نمی‌بینید و نمی‌توانید فروش، خرید یا کار انبار ثبت کنید. از مالک کسب‌وکار بخواهید در «سیاست دسترسی» انبار شما را مشخص کند.',
          'No warehouse is assigned to you yet, so you see no stock and cannot record a sale, a purchase or warehouse work. Ask the business owner to assign one in the access policies.'
        )}
      </span>
    </p>
  );
}
