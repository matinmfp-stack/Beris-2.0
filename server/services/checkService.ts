import type { DatabaseSync } from 'node:sqlite';
import { statusLabelFa } from '../../src/engine/auditText.ts';
import {
  assertPeriodNotLocked,
  createReversalJournal,
  generateJournalForCheckReceipt,
  validateSayadId,
} from '../../src/engine/accounting.ts';
import { isIsoDate, jalaliDateLabel, todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { CheckRecord, CheckStatus, JournalLine } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertExpectedVersion } from '../middleware/security.ts';
import { assertActorAmountLimit, assertActorPermission, resolveActorAuth } from './actorAuthorization.ts';
import { assertSayadIdFree, buildCheckStatusJournal, lastLiveChequeEntry, postMissingRepresentationTx } from './checkLedgerService.ts';
import { getBusinessRecord, HttpServiceError, insertJournalEntryRow, type LifecycleActor } from './invoiceLifecycleService.ts';
import { partySplitLines, splitPartyMoney } from './partyAccounts.ts';
import { assertPostingDateOpen, resolveActionDateIso } from './periodLock.ts';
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
  /** The day it happened: required for a bounce or a return; when history is entered later for the rest, today otherwise. */
  dateIso?: string;
  /** Why it bounced or was given back; required for both. */
  reason?: unknown;
}

const STEP_ACTION = 'تغییر وضعیت چک';

/** Moves a cheque to its next status and posts the matching entry. */
export function changeCheckStatusTx(db: DatabaseSync, s: LifecycleActor, p: ChangeCheckStatusInput): void {
  const { nextStatus, endorsedToPartyId, expectedVersion } = p;
  /** Steps that open a debt again say why and when. */
  const reopens = nextStatus === 'bounced' ? 'برگشت' : nextStatus === 'returned' ? 'پس‌دادن' : null;
  const reason = reopens && typeof p.reason === 'string' ? p.reason.trim().slice(0, 200) : '';
  if (reopens && reason.length < 3) throw new HttpServiceError(400, `دلیل ${reopens} چک را بنویسید.`);
  if (reopens && !p.dateIso) throw new HttpServiceError(400, `تاریخ ${reopens} چک را وارد کنید.`);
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
        endorsed_to_party_id: string | null;
        endorsed_to_party_name: string | null;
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
  if (reopens && actionDateIso < row.issue_date_iso) {
    throw new HttpServiceError(400, `تاریخ ${reopens} چک نمی‌تواند پیش از تاریخ صدور آن باشد.`);
  }
  assertExpectedVersion(expectedVersion, row.version ?? 1, row);
  assertPeriodNotLocked(actionDateIso, getBusinessRecord(db, s.businessId).settings.lockedUntilIso);
  // A cheque that was given on and bounced keeps the name of who had it: that debt is open again too.
  const cameBack = row.status === 'endorsed' && nextStatus === 'bounced';
  const givenOnTo = cameBack ? row.endorsed_to_party_id : endorsedToPartyId ? String(endorsedToPartyId) : null;
  let endorsedName = cameBack ? (row.endorsed_to_party_name ?? undefined) : undefined;
  if (nextStatus === 'endorsed' && endorsedToPartyId) {
    if (String(endorsedToPartyId) === row.party_id) {
      throw new HttpServiceError(400, 'چک به صادرکنندهٔ خودش واگذار نمی‌شود؛ اگر آن را به او داده‌اید «پس‌دادن» را بزنید.');
    }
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
    endorsedToPartyId: givenOnTo ?? undefined,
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
    givenOnTo,
    endorsedName ?? null,
    nowIso,
    check.id,
    s.businessId
  );
  if (reopens) {
    const columns = nextStatus === 'bounced' ? 'bounce_reason = ?, bounced_date_iso = ?' : 'returned_reason = ?, returned_date_iso = ?';
    db.prepare(`UPDATE checks SET ${columns} WHERE id = ? AND business_id = ?`).run(reason, actionDateIso, check.id, s.businessId);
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
    action: STEP_ACTION,
    targetType: 'check',
    targetId: check.id,
    summary: `وضعیت چک ${check.serialNumber} از «${statusLabelFa(String(row.status))}» به «${statusLabelFa(String(nextStatus))}» تغییر یافت${reopens ? ` (${reason}، ${jalaliDateLabel(actionDateIso)})` : ''}`,
    beforeJson: JSON.stringify({ status: row.status, version: row.version ?? 1 }),
    afterJson: JSON.stringify({ status: nextStatus, endorsedToPartyId: givenOnTo, ...(reopens ? { reason, dateIso: actionDateIso } : {}) }),
  });
  });
}

/**
 * Takes back the last step of a cheque that was pressed by mistake; for a cheque still in our hands that is its
 * registration, which cancels it. The entry of that step stays and gets a mirror dated today, so every account is
 * as it was before the step. One step at a time: the step the person saw must still be the last one.
 */
export function stepBackCheckTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { checkId: string; expectedStatus: unknown; reason: unknown }
): { status: CheckStatus; reversalEntryId?: string } {
  const auth = assertActorPermission(db, actor, 'finance.check.manage', {}, 'دسترسی به تغییر وضعیت چک مجاز نیست.');
  const reason = typeof p.reason === 'string' ? p.reason.trim().slice(0, 200) : '';
  if (reason.length < 3) throw new HttpServiceError(400, 'دلیل این اصلاح را بنویسید.');
  if (typeof p.expectedStatus !== 'string' || !p.expectedStatus) throw new HttpServiceError(400, 'گامی که برمی‌گردد مشخص نیست.');

  return runInTransaction(db, () => {
    const row = db.prepare('SELECT * FROM checks WHERE id = ? AND business_id = ?').get(p.checkId, actor.businessId) as
      | {
          id: string; status: CheckStatus; serial_number: string; party_name: string; amount_rial: number;
          invoice_id: string | null; settlement_payment_id: string | null;
        }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'چک یافت نشد.');
    if (row.status !== p.expectedStatus) {
      throw new HttpServiceError(409, 'وضعیت این چک در این فاصله عوض شده است. صفحه را تازه کنید و دوباره نگاه کنید.');
    }
    if (row.status === 'cancelled') throw new HttpServiceError(409, 'این چک باطل شده است؛ اگر لازم است دوباره ثبتش کنید.');
    if (row.status === 'in_flow' && (row.invoice_id || row.settlement_payment_id)) {
      throw new HttpServiceError(409, `این چک همراه ${row.invoice_id ? 'یک فاکتور' : 'یک دریافت یا پرداخت'} ثبت شده است؛ با برگرداندن همان سند باطل می‌شود.`);
    }

    const last = lastLiveChequeEntry(db, actor.businessId, row.id);
    const ofStep = row.status === 'in_flow' ? last?.id === `jrn_chk_rcpt_${row.id}` : last?.id.startsWith(`jrn_chk_${row.id}_${row.status}_`);
    const entry = last && ofStep ? { ...last, lines: JSON.parse(last.lines_json) as JournalLine[] } : undefined;
    // Placing a cheque at the bank, and giving back a bounced one, post nothing. Every other step has its entry.
    if (!entry && row.status !== 'deposited' && row.status !== 'returned') {
      throw new HttpServiceError(409, 'سند این گام در دفتر پیدا نشد و خودکار برگردانده نمی‌شود.');
    }
    // Older versions presented a bounced cheque again without an entry: the ledger still says bounced.
    const stillBounced = last?.id.startsWith(`jrn_chk_${row.id}_bounced_`) ?? false;
    const previous = row.status === 'deposited' ? (entry || stillBounced ? 'bounced' : 'in_flow') : statusBefore(db, actor.businessId, row, entry?.lines);

    const dateIso = todayIsoDate();
    assertPostingDateOpen(db, actor.businessId, dateIso);
    assertActorAmountLimit(auth, Number(row.amount_rial), { alone: entry?.created_by === actor.userId });
    const nowIso = new Date().toISOString();
    const reversal = entry
      ? createReversalJournal(
          {
            id: entry.id, businessId: actor.businessId, dateIso: entry.date_iso, referenceType: 'check', referenceId: row.id,
            description: entry.description, lines: entry.lines, createdBy: entry.created_by, createdAt: entry.created_at,
          },
          reason, actor.userId, dateIso, nowIso
        )
      : undefined;
    if (reversal) insertJournalEntryRow(db, reversal);

    // A cheque that is with someone else again names them: the entry that gave it on says who.
    const holderId =
      previous === 'endorsed'
        ? (JSON.parse(lastLiveChequeEntry(db, actor.businessId, row.id)?.lines_json ?? '[]') as JournalLine[]).find(
            (l) => l.accountCode === '1100' || l.accountCode === '2100'
          )?.partyId
        : undefined;
    db.prepare(
      `UPDATE checks SET status = ?, version = COALESCE(version, 1) + 1, updated_at = ?,
         endorsed_to_party_id = ?, endorsed_to_party_name = (SELECT name FROM parties WHERE id = ? AND business_id = checks.business_id)
         ${row.status === 'bounced' ? ', bounce_reason = NULL, bounced_date_iso = NULL' : ''}
         ${row.status === 'returned' ? ', returned_reason = NULL, returned_date_iso = NULL' : ''}
       WHERE id = ? AND business_id = ?`
    ).run(previous, nowIso, holderId ?? null, holderId ?? null, row.id, actor.businessId);

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: previous === 'cancelled' ? 'ابطال چک' : 'اصلاح آخرین گام چک',
      targetType: 'check',
      targetId: row.id,
      summary: `چک ${row.serial_number} (${row.party_name}) به مبلغ ${formatToman(Number(row.amount_rial))} از «${statusLabelFa(String(row.status))}» به «${statusLabelFa(previous)}» برگردانده شد (${reason})`,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: previous, reason, reversalEntryId: reversal?.id ?? null }),
    });
    return { status: previous, reversalEntryId: reversal?.id };
  });
}

/** Where a cheque that is not at the bank was before its present step. The ledger says it; whether it was at the bank posts nothing, so the history says that. */
function statusBefore(
  db: DatabaseSync,
  businessId: string,
  check: { id: string; status: CheckStatus },
  lines: JournalLine[] | undefined
): CheckStatus {
  const tookFromHand = lines?.some((l) => l.accountCode === '1120' || l.accountCode === '2120') ?? false;
  const recorded = (
    db
      .prepare(
        `SELECT json_extract(before_json, '$.status') AS status FROM audit_logs
         WHERE business_id = ? AND target_type = 'check' AND target_id = ? AND action = ? AND json_extract(after_json, '$.status') = ?
         ORDER BY rowid DESC LIMIT 1`
      )
      .get(businessId, check.id, STEP_ACTION, check.status) as { status: string | null } | undefined
  )?.status;
  const inHand: CheckStatus = recorded === 'deposited' ? 'deposited' : 'in_flow';
  switch (check.status) {
    case 'in_flow':
      return 'cancelled';
    case 'cleared':
      return tookFromHand ? inHand : 'bounced';
    case 'bounced':
      return tookFromHand ? inHand : 'endorsed';
    case 'returned':
      return lines ? 'in_flow' : 'bounced';
    default:
      return 'in_flow';
  }
}
