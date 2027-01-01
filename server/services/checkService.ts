import type { DatabaseSync } from 'node:sqlite';
import {
  assertPeriodNotLocked,
  generateJournalForCheckReceipt,
  validateSayadId,
} from '../../src/engine/accounting.ts';
import { isIsoDate, jalaliDateLabel } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { CheckRecord, CheckStatus } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertExpectedVersion } from '../middleware/security.ts';
import { assertActorAmountLimit, resolveActorAuth } from './actorAuthorization.ts';
import { assertSayadIdFree, buildCheckStatusJournal, postMissingRepresentationTx } from './checkLedgerService.ts';
import { getBusinessRecord, HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { partySplitLines, splitPartyMoney } from './partyAccounts.ts';
import { resolveActionDateIso } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

export interface CreateCheckInput {
  direction?: unknown;
  partyId: unknown;
  sayadId: unknown;
  serialNumber?: unknown;
  bankName?: unknown;
  amountRial: number;
  issueDateIso: unknown;
  dueDateIso?: unknown;
  notes?: unknown;
}

/** Records a received or issued cheque with its receipt entry. */
export function createCheckTx(db: DatabaseSync, s: LifecycleActor, input: CreateCheckInput): CheckRecord {
  const { direction = 'receivable', partyId, issueDateIso, dueDateIso, notes = '' } = input;
  // Taken for the wrong kind, a cheque would move the debt the wrong way.
  if (direction !== 'receivable' && direction !== 'payable') {
    throw new HttpServiceError(400, 'مشخص کنید چک دریافتی است یا پرداختی.');
  }
  const sayadCheck = validateSayadId(String(input.sayadId ?? ''));
  if (!sayadCheck.valid) throw new HttpServiceError(400, sayadCheck.message ?? 'شناسه صیاد معتبر نیست.');
  const amt = input.amountRial;
  if (!Number.isSafeInteger(amt) || amt <= 0) {
    throw new HttpServiceError(400, 'مبلغ چک باید عدد صحیح مثبت (ریال) باشد.');
  }
  // What is missing is asked for. A made-up serial, bank or date would describe a cheque that does not exist.
  const serialNumber = String(input.serialNumber ?? '').trim();
  const bankName = String(input.bankName ?? '').trim();
  if (!serialNumber) throw new HttpServiceError(400, 'شماره سریال چک را وارد کنید.');
  if (!bankName) throw new HttpServiceError(400, 'نام بانک چک را وارد کنید.');
  if (!isIsoDate(issueDateIso) || !isIsoDate(dueDateIso)) throw new HttpServiceError(400, 'تاریخ سررسید چک را وارد کنید.');
  return runInTransaction(db, () => {
  const party = db
    .prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?')
    .get(String(partyId), s.businessId) as { id: string; name: string } | undefined;
  if (!party) {
    throw new HttpServiceError(400, 'طرف‌حساب چک یافت نشد.');
  }
  assertActorAmountLimit(resolveActorAuth(db, s), amt);
  assertPeriodNotLocked(String(issueDateIso), getBusinessRecord(db, s.businessId).settings.lockedUntilIso);
  assertSayadIdFree(db, s.businessId, sayadCheck.normalized);
  const nowIso = new Date().toISOString();
  const check: CheckRecord = {
    id: `chk_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
    businessId: s.businessId,
    direction,
    partyId: party.id,
    partyName: party.name,
    sayadId: sayadCheck.normalized,
    serialNumber,
    bankName,
    amountRial: amt,
    issueDateIso,
    dueDateIso,
    status: 'in_flow',
    notes: String(notes),
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  db.prepare(
    `INSERT INTO checks (id, business_id, direction, party_id, party_name, sayad_id, serial_number, bank_name, amount_rial, issue_date_iso, due_date_iso, status, endorsed_to_party_id, endorsed_to_party_name, invoice_id, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, ?)`
  ).run(
    check.id,
    check.businessId,
    check.direction,
    check.partyId,
    check.partyName,
    check.sayadId,
    check.serialNumber,
    check.bankName,
    check.amountRial,
    check.issueDateIso,
    check.dueDateIso,
    check.status,
    check.notes ?? '',
    check.createdAt,
    check.updatedAt
  );

  const journal = generateJournalForCheckReceipt(check, s.userId, nowIso);
  // The receipt entry has two lines: the cheque and the party. The party's may belong to its other account.
  const receivable = check.direction === 'receivable';
  const partyLines = partySplitLines(
    party.id,
    splitPartyMoney(db, {
      businessId: s.businessId, partyId: party.id, direction: receivable ? 'receive' : 'pay', freeRial: check.amountRial,
    }),
    receivable ? 'credit' : 'debit'
  );
  journal.lines = receivable ? [journal.lines[0], ...partyLines] : [...partyLines, journal.lines[1]];
  db.prepare(
    `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
  ).run(
    journal.id,
    journal.businessId,
    journal.dateIso,
    journal.referenceType,
    journal.referenceId,
    journal.description,
    JSON.stringify(journal.lines),
    journal.createdBy,
    journal.createdAt
  );

  insertAuditLogRow(db, {
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'ثبت چک جدید',
    targetType: 'check',
    targetId: check.id,
    summary: `چک ${check.serialNumber} به مبلغ ${formatToman(check.amountRial)} (${check.partyName})`,
    afterJson: JSON.stringify(check),
  });
    return check;
  });
}

export interface ChangeCheckStatusInput {
  checkId: string;
  nextStatus: unknown;
  endorsedToPartyId?: unknown;
  expectedVersion?: unknown;
  /** The day it happened: required for a bounce; when history is entered later for the rest, today otherwise. */
  dateIso?: string;
  /** Why it bounced; required for a bounce. */
  reason?: unknown;
}

/** Moves a cheque to its next status and posts the matching entry. */
export function changeCheckStatusTx(db: DatabaseSync, s: LifecycleActor, p: ChangeCheckStatusInput): void {
  const { nextStatus, endorsedToPartyId, expectedVersion } = p;
  const bounced = nextStatus === 'bounced';
  const reason = bounced && typeof p.reason === 'string' ? p.reason.trim().slice(0, 200) : '';
  if (bounced && reason.length < 3) throw new HttpServiceError(400, 'دلیل برگشت چک را بنویسید.');
  if (bounced && !p.dateIso) throw new HttpServiceError(400, 'تاریخ برگشت چک را وارد کنید.');
  runInTransaction(db, () => {
  const row = db
    .prepare('SELECT * FROM checks WHERE id = ? AND business_id = ?')
    .get(p.checkId, s.businessId) as
    | {
        id: string;
        business_id: string;
        direction: CheckRecord['direction'];
        party_id: string;
        party_name: string;
        sayad_id: string;
        serial_number: string;
        bank_name: string;
        amount_rial: number;
        issue_date_iso: string;
        due_date_iso: string;
        status: CheckStatus;
        notes: string;
        version?: number;
        created_at: string;
        updated_at: string;
      }
    | undefined;

  if (!row) {
    throw new HttpServiceError(404, 'چک یافت نشد.');
  }
  assertActorAmountLimit(resolveActorAuth(db, s), Number(row.amount_rial), { alone: false });

  const actionDateIso = resolveActionDateIso(p.dateIso);
  if (bounced && actionDateIso < row.issue_date_iso) {
    throw new HttpServiceError(400, 'تاریخ برگشت چک نمی‌تواند پیش از تاریخ صدور آن باشد.');
  }
  assertExpectedVersion(expectedVersion, row.version ?? 1, row);
  assertPeriodNotLocked(actionDateIso, getBusinessRecord(db, s.businessId).settings.lockedUntilIso);
  let endorsedName: string | undefined;
  if (nextStatus === 'endorsed' && endorsedToPartyId) {
    const ep = db
      .prepare('SELECT name FROM parties WHERE id = ? AND business_id = ?')
      .get(String(endorsedToPartyId), s.businessId) as { name: string } | undefined;
    if (!ep) throw new HttpServiceError(404, 'طرف‌حساب گیرنده چک یافت نشد.');
    endorsedName = ep.name;
  }

  const check: CheckRecord = {
    id: row.id,
    businessId: row.business_id,
    direction: row.direction,
    partyId: row.party_id,
    partyName: row.party_name,
    sayadId: row.sayad_id,
    serialNumber: row.serial_number,
    bankName: row.bank_name,
    amountRial: row.amount_rial,
    issueDateIso: row.issue_date_iso,
    dueDateIso: row.due_date_iso,
    status: row.status,
    endorsedToPartyId: endorsedToPartyId ? String(endorsedToPartyId) : undefined,
    endorsedToPartyName: endorsedName,
    notes: row.notes,
    version: row.version ?? 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };

  const nowIso = new Date().toISOString();
  postMissingRepresentationTx(db, check, actionDateIso, s.userId, nowIso);
  const journal = buildCheckStatusJournal(
    db,
    check,
    row.status,
    nextStatus as CheckStatus,
    actionDateIso,
    s.userId,
    nowIso
  );

  db.prepare(
    `UPDATE checks SET status = ?, endorsed_to_party_id = ?, endorsed_to_party_name = ?, version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ? AND business_id = ?`
  ).run(
    String(nextStatus),
    endorsedToPartyId ? String(endorsedToPartyId) : null,
    endorsedName ?? null,
    nowIso,
    check.id,
    s.businessId
  );
  if (bounced) {
    db.prepare('UPDATE checks SET bounce_reason = ?, bounced_date_iso = ? WHERE id = ? AND business_id = ?').run(reason, actionDateIso, check.id, s.businessId);
  }

  if (journal) {
    db.prepare(
      `INSERT INTO journal_entries (id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
    ).run(
      journal.id,
      journal.businessId,
      journal.dateIso,
      journal.referenceType,
      journal.referenceId,
      journal.description,
      JSON.stringify(journal.lines),
      journal.createdBy,
      journal.createdAt
    );
  }

  insertAuditLogRow(db, {
    businessId: s.businessId,
    userId: s.userId,
    userName: s.name,
    userRole: s.role,
    action: 'تغییر وضعیت چک',
    targetType: 'check',
    targetId: check.id,
    summary: `وضعیت چک ${check.serialNumber} از ${row.status} به ${nextStatus} تغییر یافت${bounced ? ` (${reason}، ${jalaliDateLabel(actionDateIso)})` : ''}`,
    beforeJson: JSON.stringify({ status: row.status, version: row.version ?? 1 }),
    afterJson: JSON.stringify({ status: nextStatus, endorsedToPartyId: endorsedToPartyId ?? null, ...(bounced ? { reason, dateIso: actionDateIso } : {}) }),
  });
  });
}
