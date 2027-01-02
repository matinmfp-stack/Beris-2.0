import { isWarehouseAllowedFailClosed, type EffectivePermissionContext } from '../../src/engine/authorization.ts';
import type { RoleId } from '../../src/engine/osContracts.ts';
import { ACCOUNT_NAMES } from '../../src/engine/accounting.ts';
import type { InvoiceType, JournalEntry, OcrReviewItem } from '../../src/engine/types.ts';

/**
 * Who may see which audit entry, draft and scanned document. Used by both the workspace snapshot and
 * the Work Center lists, so a record hidden in one cannot appear in the other. Anything not named here
 * is hidden.
 */

const PAYROLL_TEXT_RE = /حقوق|دستمزد|payroll|فیش\s*حقوق|مساعده|بیمه\s*تامین/i;
const SENSITIVE_AUDIT_RE =
  /حقوق|دستمزد|payroll|فیش\s*حقوق|مالیات|tax|بکاپ|backup|پشتیبان|سیاست\s*دسترسی|user_policy|کد\s*ورود|رمز/i;
const PAYROLL_TARGETS = ['payroll_run', 'employee'];
const WAREHOUSE_TARGETS = ['product', 'batch', 'inventory', 'pod_handoff', 'work_task'];

export function isPayrollText(text: string): boolean {
  return PAYROLL_TEXT_RE.test(text);
}

/** As above without «حقوقی», which is a lawyer and not a salary. */
const SALARY_ENTRY_RE = /حقوق(?!ی)|فیش\s*حقوق|دستمزد|payroll|مساعده|بیمه\s*ت[اأ]مین/i;
export const RESTRICTED_ENTRY_FA = 'سند با جزئیات محدود';

/**
 * A journal entry for somebody without access to payroll. Its amounts stay, because a trial balance or a bank
 * balance that leaves entries out is wrong; who was paid, and for what, does not. What the reader wrote
 * themselves is theirs to read, but an entry that takes back another repeats the words of its writer.
 */
export function withoutPayrollDetail(entry: JournalEntry, readerId?: string): JournalEntry {
  const isPayroll = entry.referenceId?.startsWith('pr_') || entry.lines.some((l) => l.accountCode === '1150');
  const looksLikeIt =
    (entry.isReversal || entry.createdBy !== readerId) &&
    (SALARY_ENTRY_RE.test(entry.description) || entry.lines.some((l) => l.accountCode === '6100' && /حقوق(?!ی)|دستمزد/.test(l.accountName)));
  if (!isPayroll && !looksLikeIt) return entry;
  return {
    ...entry,
    description: RESTRICTED_ENTRY_FA,
    lines: entry.lines.map((l) => ({ ...l, accountName: ACCOUNT_NAMES[l.accountCode] ?? l.accountCode })),
  };
}

export interface AuditEntryFacts {
  userId: string;
  targetType: string;
  action: string;
  summary: string;
}

export function canSeeAuditEntry(ctx: EffectivePermissionContext, entry: AuditEntryFacts): boolean {
  if (!ctx.active) return false;
  if (ctx.isOwnerOrAdmin) return true;
  const text = `${entry.action} ${entry.summary}`;
  const isPayroll = PAYROLL_TARGETS.includes(entry.targetType);
  const has = (role: RoleId) => ctx.activeRoles.includes(role);

  if (isPayroll) return ctx.scopes.payrollAllowed;
  if (entry.targetType === 'user_policy') return false;
  if (has('accountant')) return ctx.scopes.payrollAllowed || !isPayrollText(text);
  if (has('hr')) return entry.userId === ctx.userId;
  if (SENSITIVE_AUDIT_RE.test(text)) return false;
  return entry.userId === ctx.userId || (has('warehouse') && WAREHOUSE_TARGETS.includes(entry.targetType));
}

const isPurchase = (type: InvoiceType) => type === 'purchase' || type === 'purchase_return';

/** Whoever runs the business, and the accountant, are not held to their own customers or warehouses. */
const seesEveryRecord = (ctx: EffectivePermissionContext): boolean =>
  ctx.isOwnerOrAdmin || ctx.activeRoles.includes('admin') || ctx.activeRoles.includes('accountant');

/**
 * A customer is seen by the seller it is given to; a supplier by whoever buys or receives goods. The
 * same answer as the list of customers and suppliers in the person's workspace.
 */
export function canSeeParty(ctx: EffectivePermissionContext, party: { type: string; assignedSalespersonId: string | null }): boolean {
  if (!ctx.active) return false;
  if (seesEveryRecord(ctx)) return true;
  const has = (role: RoleId) => ctx.activeRoles.includes(role);
  const customer = party.type === 'customer' || party.type === 'both';
  const supplier = party.type === 'supplier' || party.type === 'both';
  return (
    ((has('sales') || has('medical_plugin')) && customer && party.assignedSalespersonId === ctx.userId) ||
    ((has('buyer') || has('warehouse')) && supplier)
  );
}

/** Goods are seen by everybody whose work is not personnel alone. */
export function canSeeProduct(ctx: EffectivePermissionContext): boolean {
  return ctx.active && (seesEveryRecord(ctx) || ctx.activeRoles.some((role) => role !== 'hr'));
}

export function canSeeInvoice(
  ctx: EffectivePermissionContext,
  invoice: { type: InvoiceType; createdBy: string; partyId: string; warehouseId?: string },
  isAssignedCustomer: (partyId: string) => boolean
): boolean {
  if (!ctx.active) return false;
  if (ctx.isOwnerOrAdmin || ctx.activeRoles.includes('accountant')) return true;
  if (isPurchase(invoice.type)) {
    return (
      (ctx.activeRoles.includes('buyer') || ctx.activeRoles.includes('warehouse')) &&
      isWarehouseAllowedFailClosed(ctx.scopes.warehouseScope, ctx.scopes.allowedWarehouseIds, invoice.warehouseId)
    );
  }
  return (
    (ctx.activeRoles.includes('sales') || ctx.activeRoles.includes('medical_plugin')) &&
    (invoice.createdBy === ctx.userId || isAssignedCustomer(invoice.partyId))
  );
}

export function canSeeReviewItem(
  ctx: EffectivePermissionContext,
  item: Pick<OcrReviewItem, 'kind' | 'invoiceType'>
): boolean {
  if (!ctx.active) return false;
  if (ctx.isOwnerOrAdmin || ctx.activeRoles.includes('accountant')) return true;
  if (ctx.activeRoles.includes('sales') && (item.kind === 'check_photo' || !isPurchase(item.invoiceType))) return true;
  return (
    (ctx.activeRoles.includes('buyer') || ctx.activeRoles.includes('warehouse')) &&
    item.kind !== 'check_photo' &&
    isPurchase(item.invoiceType)
  );
}
