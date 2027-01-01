import { computePartyBalances } from '../../src/engine/accounting.ts';
import { DEFAULT_EXPIRY_DAYS, readAutomationRule } from '../../src/engine/automationRules.ts';
import { findExpiringBatches, isLowStock } from '../../src/engine/inventory.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import type { WorkspaceSnapshot } from '../../src/types/workspace.ts';
import { anomalyRunSummary, scanAllBusinessAnomalies } from '../ai/agent.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';

export const NOTHING_FOUND_FA = 'موردی نبود';

/**
 * Makes the check a rule's sentence asks for and says what it found. It only reads: «بررسی انجام شد» or
 * «موردی نبود», and when the sentence asks for something else, the reason it was not done.
 */
export function runAutomationCheck(snapshot: WorkspaceSnapshot, promptText: string, today = todayIsoDate()): string {
  const rule = readAutomationRule(promptText);
  if (!rule.ok) throw new HttpServiceError(409, `انجام نشد: ${rule.reason}`);
  const found = (names: string[], what: string): string =>
    names.length === 0
      ? `${NOTHING_FOUND_FA}: ${rule.actionSummary}.`
      : `بررسی انجام شد: ${toPersianDigits(names.length)} ${what}: ${names.slice(0, 3).join('، ')}${names.length > 3 ? ' و …' : ''}.`;

  if (rule.triggerType === 'overdue_check') {
    const late = computePartyBalances(snapshot.parties, snapshot.invoices, snapshot.checks, snapshot.journalEntries, today)
      .filter((b) => b.netReceivableRial > 0 && b.maxOverdueDays >= (rule.days ?? 1))
      .sort((a, b) => b.maxOverdueDays - a.maxOverdueDays);
    return found(late.map((b) => `${b.partyName} (${toPersianDigits(b.maxOverdueDays)} روز)`), 'مشتری با سررسید گذشته');
  }
  if (rule.triggerType === 'expiry_watch') {
    const expiring = findExpiringBatches(snapshot.batches, snapshot.products, snapshot.warehouses, today, rule.days ?? DEFAULT_EXPIRY_DAYS);
    return found(expiring.map((e) => `${e.productName} (${e.batch.lotNumber})`), 'بچ نزدیک انقضا یا گذشته از آن');
  }
  if (rule.triggerType === 'low_stock') {
    return found(snapshot.products.filter(isLowStock).map((p) => p.name), 'کالا در نقطهٔ سفارش یا زیر آن');
  }
  const scan = scanAllBusinessAnomalies(snapshot, today);
  return `${scan.total === 0 ? NOTHING_FOUND_FA : 'بررسی انجام شد'}: ${anomalyRunSummary(scan)}`;
}
