import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { statusLabelFa } from '../../src/engine/auditText.ts';
import { generateJournalForCheckStatusChange, validateSayadId } from '../../src/engine/accounting.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { CheckRecord, CheckStatus, ChequeDetails, JournalEntry, JournalLine } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { partySplitLines, splitPartyMoney, type PartyAccount, type PartySplit } from './partyAccounts.ts';
import { runInTransaction } from './transaction.ts';

export function insertCheckJournalRow(db: DatabaseSync, journal: JournalEntry): void {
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

interface ChequeEntryRow {
  id: string;
  date_iso: string;
  description: string;
  lines_json: string;
  created_by: string;
  created_at: string;
}

/** The entry of the step a cheque is in now: the last one of this cheque that was not taken back. */
export function lastLiveChequeEntry(db: DatabaseSync, businessId: string, checkId: string): ChequeEntryRow | undefined {
  return db
    .prepare(
      `SELECT j.id, j.date_iso, j.description, j.lines_json, j.created_by, j.created_at FROM journal_entries j
       WHERE j.business_id = ? AND j.reference_type = 'check' AND j.reference_id = ?
         AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.business_id = j.business_id AND r.reverses_entry_id = j.id)
       ORDER BY j.rowid DESC LIMIT 1`
    )
    .get(businessId, checkId) as ChequeEntryRow | undefined;
}

/** What the lines of an entry put on the two accounts of a party, whichever side they are on. */
function partySplitOf(linesJson: string | undefined, partyId: string): PartySplit {
  const split: PartySplit = { '1100': 0, '2100': 0 };
  for (const l of JSON.parse(linesJson ?? '[]') as JournalLine[]) {
    if (l.partyId === partyId && (l.accountCode === '1100' || l.accountCode === '2100')) {
      split[l.accountCode] += l.debitRial + l.creditRial;
    }
  }
  return split;
}

/**
 * The account a cheque settled. A cheque given back to a customer paid 1100, not 2100, so its bounce has
 * to open 1100 again. After a bounce, or once it was given back, it is whatever that step posted.
 */
function chequeSettledAccounts(db: DatabaseSync, check: CheckRecord, previousStatus: CheckStatus): PartySplit {
  const entry = (where: string, ...params: string[]) =>
    (
      db
        .prepare(`SELECT lines_json FROM journal_entries WHERE business_id = ? AND ${where} ORDER BY rowid DESC LIMIT 1`)
        .get(check.businessId, ...params) as { lines_json: string } | undefined
    )?.lines_json;
  if (previousStatus === 'bounced') {
    const steps = [`jrn_chk_${check.id}_bounced_`, `jrn_chk_${check.id}_returned_`];
    return partySplitOf(
      entry(
        `reference_id = ? AND (substr(id, 1, ${steps[0].length}) = ? OR substr(id, 1, ${steps[1].length}) = ?)
         AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.business_id = journal_entries.business_id AND r.reverses_entry_id = journal_entries.id)`,
        check.id, ...steps
      ),
      check.partyId
    );
  }
  const link = db.prepare('SELECT settlement_payment_id AS id FROM checks WHERE id = ? AND business_id = ?').get(check.id, check.businessId) as
    | { id: string | null }
    | undefined;
  if (!link?.id) return partySplitOf(entry('id = ?', `jrn_chk_rcpt_${check.id}`), check.partyId);

  const paid = partySplitOf(
    entry('id = (SELECT journal_entry_id FROM settlement_payments WHERE id = ?)', link.id),
    check.partyId
  );
  if (paid['1100'] === 0 || paid['2100'] === 0) return paid;
  // One payment for both accounts: as in `loadBouncedByInvoice`, what was left over loses its cover
  // first, then the invoices, the last one first. Each cheque of the payment stands for its own part.
  const allocations = db
    .prepare(
      `SELECT i.type, a.allocated_amount_rial AS amount FROM settlement_allocations a JOIN invoices i ON i.id = a.invoice_id AND i.business_id = a.business_id
       WHERE a.business_id = ? AND a.payment_id = ? AND a.status = 'active' ORDER BY a.rowid DESC`
    )
    .all(check.businessId, link.id) as Array<{ type: string; amount: number }>;
  const parts = allocations.map((a) => ({
    code: (a.type === 'sale' || a.type === 'sale_return' ? '1100' : '2100') as PartyAccount,
    amount: Number(a.amount),
  }));
  for (const code of ['1100', '2100'] as const) {
    const free = paid[code] - parts.filter((x) => x.code === code).reduce((s, x) => s + x.amount, 0);
    if (free > 0) parts.unshift({ code, amount: free });
  }
  let skip = Number(
    (
      db
        .prepare(
          `SELECT COALESCE(SUM(amount_rial), 0) AS total FROM checks
           WHERE business_id = ? AND settlement_payment_id = ? AND rowid < (SELECT rowid FROM checks WHERE id = ?)`
        )
        .get(check.businessId, link.id, check.id) as { total: number }
    ).total
  );
  let left = check.amountRial;
  const split: PartySplit = { '1100': 0, '2100': 0 };
  for (const x of parts) {
    const open = Math.max(0, x.amount - skip);
    skip = Math.max(0, skip - x.amount);
    const part = Math.min(open, left);
    split[x.code] += part;
    left -= part;
  }
  return split;
}

/** The entry of a cheque's next status, on the account of the party that the cheque really settled. */
export function buildCheckStatusJournal(
  db: DatabaseSync,
  check: CheckRecord,
  previousStatus: CheckStatus,
  nextStatus: CheckStatus,
  actionDateIso: string,
  userId: string,
  nowIso: string
): JournalEntry | null {
  const journal = generateJournalForCheckStatusChange(check, previousStatus, nextStatus, actionDateIso, userId, nowIso);
  const endorsed = nextStatus === 'endorsed';
  const partyId = endorsed ? check.endorsedToPartyId : check.partyId;
  const own: PartyAccount = check.direction === 'receivable' && !endorsed ? '1100' : '2100';
  const index = journal ? journal.lines.findIndex((l) => l.accountCode === own && l.partyId === partyId) : -1;
  if (!journal || index < 0 || !partyId) return journal;
  const split = endorsed
    ? splitPartyMoney(db, { businessId: check.businessId, partyId, direction: 'pay', freeRial: check.amountRial })
    : chequeSettledAccounts(db, check, previousStatus);
  // Cheques older than their entries' present form say nothing about it; they keep the account of their direction.
  if (split['1100'] + split['2100'] !== check.amountRial) return journal;
  const lines = [...journal.lines];
  lines.splice(index, 1, ...partySplitLines(partyId, split, lines[index].debitRial > 0 ? 'debit' : 'credit'));
  if (previousStatus === 'endorsed' && check.endorsedToPartyId) {
    // The one who had the cheque is owed again on the accounts that giving it on had closed.
    const closed = partySplitOf(lastLiveChequeEntry(db, check.businessId, check.id)?.lines_json, check.endorsedToPartyId);
    if (closed['1100'] + closed['2100'] === check.amountRial) {
      lines.splice(-1, 1, ...partySplitLines(check.endorsedToPartyId, closed, 'credit'));
    }
  }
  return { ...journal, lines };
}

/**
 * Cheques re-deposited after a bounce by an older version have no entry for the re-deposit: the
 * cheque says `deposited` while the ledger still says `bounced`. Before such a cheque changes
 * status again, post the missing entry (dated today, not back-dated) so the next entry starts
 * from the right balance. Does nothing for every other cheque.
 */
export function postMissingRepresentationTx(
  db: DatabaseSync,
  check: CheckRecord,
  actionDateIso: string,
  userId: string,
  nowIso: string
): JournalEntry | null {
  if (check.status !== 'deposited') return null;
  const last = lastLiveChequeEntry(db, check.businessId, check.id);
  if (!last?.id.startsWith(`jrn_chk_${check.id}_bounced_`)) return null;
  const journal = buildCheckStatusJournal(db, check, 'bounced', 'deposited', actionDateIso, userId, nowIso);
  if (journal) insertCheckJournalRow(db, journal);
  return journal;
}

/** Validates cheque details entered with a payment. Throws when anything that identifies the cheque is missing. */
export function requireChequeDetails(input: Partial<ChequeDetails> | null | undefined): ChequeDetails {
  const sayad = validateSayadId(String(input?.sayadId ?? ''));
  const serialNumber = String(input?.serialNumber ?? '').trim();
  const bankName = String(input?.bankName ?? '').trim();
  const dueDateIso = String(input?.dueDateIso ?? '').trim();
  if (!sayad.valid) throw new HttpServiceError(400, `پرداخت با چک: ${sayad.message}`);
  if (!serialNumber || !bankName) {
    throw new HttpServiceError(400, 'پرداخت با چک: شماره سریال و نام بانک چک را وارد کنید.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDateIso)) {
    throw new HttpServiceError(400, 'پرداخت با چک: تاریخ سررسید چک را وارد کنید.');
  }
  return { sayadId: sayad.normalized, serialNumber, bankName, dueDateIso };
}

/**
 * A Sayad id belongs to one cheque for good, so a second record would count the same money twice.
 * Only a cancelled record gives its id back.
 */
export function assertSayadIdFree(db: DatabaseSync, businessId: string, sayadId: string): void {
  const taken = db
    .prepare("SELECT serial_number FROM checks WHERE business_id = ? AND sayad_id = ? AND status != 'cancelled' LIMIT 1")
    .get(businessId, sayadId) as { serial_number: string } | undefined;
  if (taken) {
    throw new HttpServiceError(
      409,
      `چکی با این شناسه صیاد پیش‌تر ثبت شده است (سریال ${taken.serial_number}). همان چک را در فهرست چک‌ها پیدا کنید؛ برای دادن آن به دیگری «واگذاری» را بزنید.`
    );
  }
}

/**
 * Records the cheque behind a payment that the invoice or settlement entry has already posted to
 * 1120/2120. Deliberately posts nothing: a receipt entry here would count the cheque twice.
 */
export function insertPaymentChequeTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: {
    direction: CheckRecord['direction'];
    partyId: string;
    partyName: string;
    amountRial: number;
    issueDateIso: string;
    cheque: Partial<ChequeDetails> | null | undefined;
    invoiceId?: string;
    settlementPaymentId?: string;
    documentLabel: string;
    /** Only for importing an old file, which keeps its repeated ids and reports them. */
    repeatedSayad?: boolean;
  }
): string {
  const details = requireChequeDetails(p.cheque);
  if (!p.repeatedSayad) assertSayadIdFree(db, actor.businessId, details.sayadId);
  const id = `chk_${randomUUID()}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO checks (id, business_id, direction, party_id, party_name, sayad_id, serial_number, bank_name, amount_rial,
       issue_date_iso, due_date_iso, status, invoice_id, settlement_payment_id, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'in_flow', ?, ?, ?, ?, ?)`
  ).run(
    id,
    actor.businessId,
    p.direction,
    p.partyId,
    p.partyName,
    details.sayadId,
    details.serialNumber,
    details.bankName,
    p.amountRial,
    p.issueDateIso,
    details.dueDateIso,
    p.invoiceId ?? null,
    p.settlementPaymentId ?? null,
    `بابت ${p.documentLabel}`,
    nowIso,
    nowIso
  );
  insertAuditLogRow(db, {
    businessId: actor.businessId,
    userId: actor.userId,
    userName: actor.name,
    userRole: actor.role,
    action: 'ثبت چک جدید',
    targetType: 'check',
    targetId: id,
    summary: `چک ${details.serialNumber} به مبلغ ${formatToman(p.amountRial)} (${p.partyName}) بابت ${p.documentLabel}`,
  });
  return id;
}

/**
 * Cancels the cheques of an invoice or settlement that is being reversed, so that the reversal of
 * the original entry leaves 1120/2120 at zero. Refused once a cheque was collected or endorsed.
 */
export function cancelLinkedChequesTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  link: { invoiceId: string } | { settlementPaymentId: string },
  actionDateIso: string
): void {
  const [column, id] =
    'invoiceId' in link ? ['invoice_id', link.invoiceId] : ['settlement_payment_id', link.settlementPaymentId];
  const rows = db
    .prepare(`SELECT * FROM checks WHERE business_id = ? AND ${column} = ? AND status != 'cancelled'`)
    .all(actor.businessId, id) as Array<Record<string, string | number | null>>;
  const nowIso = new Date().toISOString();
  for (const r of rows) {
    const status = String(r.status) as CheckStatus;
    const check: CheckRecord = {
      id: String(r.id),
      businessId: actor.businessId,
      direction: r.direction === 'payable' ? 'payable' : 'receivable',
      partyId: String(r.party_id),
      partyName: String(r.party_name),
      sayadId: String(r.sayad_id),
      serialNumber: String(r.serial_number),
      bankName: String(r.bank_name),
      amountRial: Number(r.amount_rial),
      issueDateIso: String(r.issue_date_iso),
      dueDateIso: String(r.due_date_iso),
      status,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
    if (status === 'cleared' || status === 'endorsed') {
      throw new HttpServiceError(
        409,
        `چک ${check.serialNumber} این سند ${status === 'cleared' ? 'وصول' : 'واگذار'} شده است و سند قابل برگردان نیست. اگر این گام چک اشتباه بوده، اول آن را در پروندهٔ چک برگردانید.`
      );
    }
    postMissingRepresentationTx(db, check, actionDateIso, actor.userId, nowIso);
    if (status === 'bounced' || status === 'returned') {
      // The bounce, or giving it back, moved the amount to 1100/2100; put it back so the reversal clears 1120/2120.
      const undo = buildCheckStatusJournal(db, check, 'bounced', 'deposited', actionDateIso, actor.userId, nowIso);
      if (undo) insertCheckJournalRow(db, undo);
    }
    db.prepare(
      `UPDATE checks SET status = 'cancelled', version = COALESCE(version, 1) + 1, updated_at = ? WHERE id = ? AND business_id = ?`
    ).run(nowIso, check.id, actor.businessId);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ابطال چک',
      targetType: 'check',
      targetId: check.id,
      summary: `چک ${check.serialNumber} به دلیل برگردان سند مرتبط باطل شد (وضعیت قبلی: ${statusLabelFa(status)})`,
    });
  }
}

export interface ChequePaymentGap {
  documentType: 'invoice' | 'settlement';
  documentId: string;
  number: string;
  direction: CheckRecord['direction'];
  partyId: string;
  partyName: string;
  amountRial: number;
  dateIso: string;
}

/** Posted cheque payments (1120/2120) that have no cheque record to collect, bounce or remind about. */
export function findChequePaymentsWithoutCheque(db: DatabaseSync, businessId: string): ChequePaymentGap[] {
  const invoices = db
    .prepare(
      `SELECT i.id, i.number, i.type, i.party_id, i.party_name, i.issue_date_iso,
              json_extract(i.data_json, '$.paidCheckRial') AS amount
       FROM invoices i
       WHERE i.business_id = ? AND i.status = 'confirmed' AND i.type IN ('sale', 'purchase')
         AND json_valid(i.data_json) AND COALESCE(json_extract(i.data_json, '$.paidCheckRial'), 0) > 0
         AND NOT EXISTS (SELECT 1 FROM checks c WHERE c.business_id = i.business_id AND c.invoice_id = i.id)
       ORDER BY i.issue_date_iso`
    )
    .all(businessId) as Array<Record<string, string | number>>;
  const gaps: ChequePaymentGap[] = invoices.map((r) => ({
    documentType: 'invoice',
    documentId: String(r.id),
    number: String(r.number),
    direction: r.type === 'purchase' ? 'payable' : 'receivable',
    partyId: String(r.party_id),
    partyName: String(r.party_name),
    amountRial: Number(r.amount),
    dateIso: String(r.issue_date_iso),
  }));

  const payments = db
    .prepare(
      `SELECT p.id, p.direction, p.party_id, p.party_name, p.date_iso, p.instruments_json,
              (SELECT COUNT(*) FROM checks c WHERE c.business_id = p.business_id AND c.settlement_payment_id = p.id) AS linked
       FROM settlement_payments p
       WHERE p.business_id = ? AND p.status = 'posted' AND p.instruments_json LIKE '%"cheque"%'
       ORDER BY p.date_iso`
    )
    .all(businessId) as Array<Record<string, string | number>>;
  for (const p of payments) {
    const instruments = JSON.parse(String(p.instruments_json)) as Array<{ kind: string; amountRial: number }>;
    for (const inst of instruments.filter((i) => i.kind === 'cheque').slice(Number(p.linked))) {
      gaps.push({
        documentType: 'settlement',
        documentId: String(p.id),
        number: String(p.id),
        direction: p.direction === 'pay' ? 'payable' : 'receivable',
        partyId: String(p.party_id),
        partyName: String(p.party_name),
        amountRial: inst.amountRial,
        dateIso: String(p.date_iso),
      });
    }
  }
  return gaps;
}

/** Records the missing cheque of an already posted payment. Posts no entry: the ledger already has it. */
export function registerMissingChequeTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  p: { documentType: ChequePaymentGap['documentType']; documentId: string; cheque: Partial<ChequeDetails> }
): { checkId: string } {
  return runInTransaction(db, () => {
    const gap = findChequePaymentsWithoutCheque(db, actor.businessId).find(
      (g) => g.documentType === p.documentType && g.documentId === p.documentId
    );
    if (!gap) throw new HttpServiceError(404, 'سندی با پرداخت چکی و بدون چک ثبت‌شده یافت نشد.');
    const checkId = insertPaymentChequeTx(db, actor, {
      ...gap,
      issueDateIso: gap.dateIso,
      cheque: p.cheque,
      invoiceId: gap.documentType === 'invoice' ? gap.documentId : undefined,
      settlementPaymentId: gap.documentType === 'settlement' ? gap.documentId : undefined,
      documentLabel: gap.documentType === 'invoice' ? `فاکتور ${gap.number}` : 'سند تسویه',
    });
    return { checkId };
  });
}
