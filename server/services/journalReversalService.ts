import type { DatabaseSync } from 'node:sqlite';
import { createReversalJournal } from '../../src/engine/accounting.ts';
import { todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { JournalEntry, JournalLine } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorAmountLimit, assertActorPermission } from './actorAuthorization.ts';
import { HttpServiceError, insertJournalEntryRow, type LifecycleActor } from './invoiceLifecycleService.ts';
import { assertPostingDateOpen } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

/**
 * Takes back a manual entry or an expense with a mirror entry dated today. The original is never edited: the
 * mirror names it, and being named is what makes it reversed. Entries of other documents are taken back from
 * the document itself, because more than the ledger has to change there.
 */
export function reverseEntryTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  target: { entryId: string } | { expenseId: string },
  reasonInput: unknown
): { reversalEntryId: string } {
  const auth = assertActorPermission(db, actor, 'finance.journal.reverse', {}, 'برگردان سند ثبت‌شده فقط با مالک یا حسابدار است.');
  const reason = typeof reasonInput === 'string' ? reasonInput.trim().slice(0, 200) : '';
  if (reason.length < 3) throw new HttpServiceError(400, 'دلیل برگرداندن سند را بنویسید.');

  return runInTransaction(db, () => {
    const row = ('entryId' in target
      ? db.prepare('SELECT * FROM journal_entries WHERE id = ? AND business_id = ?').get(target.entryId, actor.businessId)
      : db
          .prepare("SELECT * FROM journal_entries WHERE reference_id = ? AND business_id = ? AND reference_type = 'expense' AND is_reversal = 0")
          .get(target.expenseId, actor.businessId)) as
      | { id: string; date_iso: string; reference_type: JournalEntry['referenceType']; reference_id: string; description: string; lines_json: string; created_by: string; created_at: string; is_reversal: number }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'سند حسابداری یافت نشد.');
    if (row.is_reversal === 1 || row.reference_type === 'reversal') {
      throw new HttpServiceError(400, 'این خودش سند برگردان است و دوباره برگردانده نمی‌شود؛ اگر لازم است سند تازه ثبت کنید.');
    }
    const expense =
      row.reference_type === 'expense'
        ? (db.prepare('SELECT id FROM expenses WHERE id = ? AND business_id = ?').get(row.reference_id, actor.businessId) as { id: string } | undefined)
        : undefined;
    if (row.reference_type !== 'manual' && !expense) {
      throw new HttpServiceError(400, 'این سند از یک مدرک دیگر ساخته شده است و از اینجا برگردانده نمی‌شود؛ فقط سند دستی و هزینه از اینجا برمی‌گردد.');
    }
    if (db.prepare('SELECT 1 FROM journal_entries WHERE reverses_entry_id = ? AND business_id = ?').get(row.id, actor.businessId)) {
      throw new HttpServiceError(409, 'این سند پیش‌تر برگردانده شده است.');
    }

    const original: JournalEntry = {
      id: row.id,
      businessId: actor.businessId,
      dateIso: row.date_iso,
      referenceType: row.reference_type,
      referenceId: row.reference_id,
      description: row.description,
      lines: JSON.parse(row.lines_json) as JournalLine[],
      createdBy: row.created_by,
      createdAt: row.created_at,
    };
    const dateIso = todayIsoDate();
    // Like an invoice: a closed period is closed for taking back too.
    assertPostingDateOpen(db, actor.businessId, original.dateIso);
    assertPostingDateOpen(db, actor.businessId, dateIso);
    const amountRial = original.lines.reduce((sum, l) => sum + l.debitRial, 0);
    assertActorAmountLimit(auth, amountRial, { alone: original.createdBy === actor.userId });

    const reversal = createReversalJournal(original, reason, actor.userId, dateIso, new Date().toISOString());
    insertJournalEntryRow(db, reversal);
    if (expense) db.prepare("UPDATE expenses SET status = 'reversed' WHERE id = ? AND business_id = ?").run(expense.id, actor.businessId);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: expense ? 'برگردان هزینه' : 'برگردان سند دستی',
      targetType: expense ? 'expense' : 'journal',
      targetId: expense?.id ?? original.id,
      summary: `«${original.description}» به مبلغ ${formatToman(amountRial)} برگردانده شد (${reason})`,
      afterJson: JSON.stringify({ reversalEntryId: reversal.id, reason }),
    });
    return { reversalEntryId: reversal.id };
  });
}
