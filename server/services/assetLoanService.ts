import type { DatabaseSync } from 'node:sqlite';
import { ACCOUNT_NAMES, assertJournalBalanced, ledgerBalancesByDocument } from '../../src/engine/accounting.ts';
import { isIsoDate, jalaliDateLabel, jalaliMonthLength, jalaliToIsoDate, toJalali, todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type { AccountCode, FixedAssetRecord, JournalEntry, JournalLine, LoanObligation } from '../../src/engine/types.ts';
import { insertAuditLogRow } from '../db.ts';
import { assertActorAmountLimit, resolveActorAuth } from './actorAuthorization.ts';
import { HttpServiceError, type LifecycleActor } from './invoiceLifecycleService.ts';
import { assertPostingDateOpen, resolveActionDateIso } from './periodLock.ts';
import { runInTransaction } from './transaction.ts';

/**
 * Fixed assets and loans, each saved together with its journal entry. What a loan still owes and whether an
 * asset is on the books are read from the journal; nothing about them is stored a second time.
 */

const CASH_ACCOUNTS: Record<string, AccountCode> = { cash: '1010', bank: '1020' };
const newId = (prefix: string) => `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
const line = (accountCode: AccountCode, debitRial: number, creditRial: number, note = '', partyId?: string): JournalLine => ({
  accountCode,
  accountName: note ? `${ACCOUNT_NAMES[accountCode]} (${note})` : ACCOUNT_NAMES[accountCode],
  ...(partyId ? { partyId } : {}),
  debitRial,
  creditRial,
});

function cleanName(value: unknown, messageFa: string): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (name.length < 2) throw new HttpServiceError(400, messageFa);
  return name.slice(0, 160);
}

/** A whole number as it was sent. Anything else is refused, never rounded or read as zero. */
function wholeNumber(value: unknown, min: number, messageFa: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min) throw new HttpServiceError(400, messageFa);
  return value;
}

function cashAccount(source: unknown, messageFa: string): AccountCode {
  const account = Object.hasOwn(CASH_ACCOUNTS, String(source)) ? CASH_ACCOUNTS[String(source)] : undefined;
  if (!account) throw new HttpServiceError(400, messageFa);
  return account;
}

function postEntry(
  db: DatabaseSync,
  actor: LifecycleActor,
  entry: Pick<JournalEntry, 'id' | 'dateIso' | 'referenceType' | 'referenceId' | 'description' | 'lines'>
): void {
  assertPostingDateOpen(db, actor.businessId, entry.dateIso);
  assertJournalBalanced(entry.lines);
  // One person records and posts it alone, as with an expense or a manual entry.
  assertActorAmountLimit(resolveActorAuth(db, actor), entry.lines.reduce((sum, l) => sum + l.debitRial, 0));
  db.prepare(
    `INSERT INTO journal_entries (
      id, business_id, date_iso, reference_type, reference_id, description, lines_json, created_by, created_at, is_reversal, reverses_entry_id
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
  ).run(
    entry.id, actor.businessId, entry.dateIso, entry.referenceType, entry.referenceId, entry.description,
    JSON.stringify(entry.lines), actor.userId, new Date().toISOString()
  );
}

function audit(db: DatabaseSync, actor: LifecycleActor, row: { action: string; targetType: 'fixed_asset' | 'loan'; targetId: string; summary: string; after?: unknown }): void {
  insertAuditLogRow(db, {
    businessId: actor.businessId,
    userId: actor.userId,
    userName: actor.name,
    userRole: actor.role,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    summary: row.summary,
    ...(row.after ? { afterJson: JSON.stringify(row.after) } : {}),
  });
}

/** What the books hold for this asset or loan; undefined when it has no entry. */
function bookBalance(db: DatabaseSync, businessId: string, kind: 'asset' | 'loan', id: string): number | undefined {
  const rows = db
    .prepare('SELECT id, reference_type, lines_json, reverses_entry_id FROM journal_entries WHERE business_id = ? AND reference_id = ?')
    .all(businessId, id) as Array<{ id: string; reference_type: JournalEntry['referenceType']; lines_json: string; reverses_entry_id: string | null }>;
  return ledgerBalancesByDocument(
    rows.map((r) => ({
      id: r.id,
      referenceType: r.reference_type,
      referenceId: id,
      lines: JSON.parse(r.lines_json) as JournalLine[],
      reversesEntryId: r.reverses_entry_id ?? undefined,
    })),
    kind
  ).get(id);
}

/** Who or what paid for the asset. «از پیش داشتم» belongs to the opening balance of the business. */
function assetCreditLine(db: DatabaseSync, businessId: string, source: unknown, supplierPartyId: unknown, costRial: number): { line: JournalLine; wordFa: string } {
  if (source === 'owned') return { line: line('3100', 0, costRial), wordFa: 'از پیش موجود' };
  if (source === 'supplier') {
    const party = db.prepare('SELECT id, name FROM parties WHERE id = ? AND business_id = ?').get(String(supplierPartyId ?? ''), businessId) as
      | { id: string; name: string }
      | undefined;
    if (!party) throw new HttpServiceError(400, 'فروشندهٔ دارایی را از طرف‌حساب‌ها انتخاب کنید.');
    return { line: line('2100', 0, costRial, '', party.id), wordFa: `نسیه از ${party.name}` };
  }
  const account = cashAccount(source, 'مشخص کنید پول دارایی از کجا پرداخت شده است: صندوق، بانک، نسیه از فروشنده، یا از پیش داشته‌اید.');
  return { line: line(account, 0, costRial), wordFa: account === '1010' ? 'پرداخت از صندوق' : 'پرداخت از بانک' };
}

export function createFixedAssetTx(db: DatabaseSync, actor: LifecycleActor, input: Record<string, unknown>): { asset: FixedAssetRecord } {
  return runInTransaction(db, () => {
    const name = cleanName(input.name, 'نام دارایی ثابت الزامی است.');
    const cost = wholeNumber(input.purchaseCostRial, 1, 'بهای خرید دارایی را وارد کنید.');
    const life = wholeNumber(input.usefulLifeMonths, 1, 'عمر مفید را به ماه وارد کنید.');
    const salvage = wholeNumber(input.salvageValueRial ?? 0, 0, 'ارزش اسقاط خوانا نیست.');
    if (salvage > cost) throw new HttpServiceError(400, 'ارزش اسقاط از بهای خرید بیشتر است.');
    const purchaseDateIso = resolveActionDateIso(input.purchaseDateIso as string | undefined);
    const credit = assetCreditLine(db, actor.businessId, input.paymentSource, input.supplierPartyId, cost);
    const countRow = db.prepare('SELECT COUNT(*) as c FROM fixed_assets WHERE business_id = ?').get(actor.businessId) as { c: number };

    const asset: FixedAssetRecord = {
      id: newId('ast'),
      businessId: actor.businessId,
      assetCode: String(input.assetCode || `AST-${101 + countRow.c}`).trim(),
      name,
      category: String(input.category || 'تجهیزات').trim(),
      purchaseDateIso,
      purchaseCostRial: cost,
      usefulLifeMonths: life,
      salvageValueRial: salvage,
      status: 'active',
      createdAt: new Date().toISOString(),
      inLedger: true,
    };
    db.prepare(
      `INSERT INTO fixed_assets (id, business_id, asset_code, name, category, purchase_date_iso, purchase_cost_rial, useful_life_months, salvage_value_rial, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`
    ).run(
      asset.id, asset.businessId, asset.assetCode, asset.name, asset.category, asset.purchaseDateIso,
      asset.purchaseCostRial, asset.usefulLifeMonths, asset.salvageValueRial, asset.createdAt
    );
    postEntry(db, actor, {
      id: `jrn_ast_${asset.id}`,
      // What the business already had enters the books on the day it is entered, not in an old period.
      dateIso: input.paymentSource === 'owned' ? todayIsoDate() : purchaseDateIso,
      referenceType: 'asset',
      referenceId: asset.id,
      description: `${input.paymentSource === 'owned' ? 'مانده افتتاحیه دارایی ثابت' : 'خرید دارایی ثابت'} «${asset.name}» (${asset.assetCode})`,
      lines: [line('1500', cost, 0), credit.line],
    });
    audit(db, actor, {
      action: 'ثبت دارایی ثابت',
      targetType: 'fixed_asset',
      targetId: asset.id,
      summary: `ثبت دارایی «${asset.name}» (${asset.assetCode}) به مبلغ ${formatToman(cost)}؛ ${credit.wordFa}`,
      after: asset,
    });
    return { asset };
  });
}

/** Puts an asset that was saved before assets had entries on the books, against the opening balance. */
export function postAssetOpeningTx(db: DatabaseSync, actor: LifecycleActor, assetId: string): { journalEntryId: string } {
  return runInTransaction(db, () => {
    const row = db.prepare('SELECT name, asset_code, purchase_cost_rial FROM fixed_assets WHERE id = ? AND business_id = ?').get(assetId, actor.businessId) as
      | { name: string; asset_code: string; purchase_cost_rial: number }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'دارایی ثابت یافت نشد.');
    if (bookBalance(db, actor.businessId, 'asset', assetId) !== undefined) throw new HttpServiceError(409, 'این دارایی پیش‌تر در دفتر ثبت شده است.');
    const journalEntryId = newId('jrn_ast_open');
    postEntry(db, actor, {
      id: journalEntryId,
      dateIso: todayIsoDate(),
      referenceType: 'asset',
      referenceId: assetId,
      description: `مانده افتتاحیه دارایی ثابت «${row.name}» (${row.asset_code})`,
      lines: [line('1500', row.purchase_cost_rial, 0), line('3100', 0, row.purchase_cost_rial)],
    });
    audit(db, actor, {
      action: 'ثبت دارایی قدیمی در دفتر',
      targetType: 'fixed_asset',
      targetId: assetId,
      summary: `دارایی «${row.name}» به مبلغ ${formatToman(row.purchase_cost_rial)} به‌عنوان مانده افتتاحیه در دفتر ثبت شد`,
    });
    return { journalEntryId };
  });
}

export function createLoanTx(db: DatabaseSync, actor: LifecycleActor, input: Record<string, unknown>): { loan: LoanObligation } {
  return runInTransaction(db, () => {
    const lenderName = cleanName(input.lenderName, 'نام بانک یا وام‌دهنده الزامی است.');
    const principal = wholeNumber(input.principalRial, 1, 'اصل وام را وارد کنید.');
    const installment = wholeNumber(input.monthlyInstallmentRial, 1, 'مبلغ هر قسط را وارد کنید.');
    const remaining = wholeNumber(input.remainingInstallments, 1, 'تعداد اقساط باقی‌مانده را وارد کنید.');
    const nextDueDateIso = input.nextDueDateIso ?? todayIsoDate();
    if (!isIsoDate(nextDueDateIso)) throw new HttpServiceError(400, 'تاریخ سررسید قسط بعدی خوانا نیست.');
    const existing = input.source === 'existing';
    const balance = existing ? wholeNumber(input.balanceRial, 1, 'ماندهٔ اصل وام را که هنوز بدهکارید وارد کنید.') : principal;
    if (balance > principal) throw new HttpServiceError(400, 'ماندهٔ اصل وام از خود وام بیشتر است.');
    const debitAccount: AccountCode = existing
      ? '3100'
      : cashAccount(input.source, 'مشخص کنید پول وام کجا آمده است: بانک، صندوق، یا وام را پیش‌تر گرفته‌اید.');
    // A loan taken before enters the books today; a new one on the day its money came.
    const dateIso = existing ? todayIsoDate() : resolveActionDateIso(input.receivedDateIso as string | undefined);

    const loan: LoanObligation = {
      id: newId('lon'),
      businessId: actor.businessId,
      lenderName,
      principalRial: principal,
      monthlyInstallmentRial: installment,
      remainingInstallments: remaining,
      nextDueDateIso,
      notes: String(input.notes ?? '').trim(),
      createdAt: new Date().toISOString(),
      inLedger: true,
      balanceRial: balance,
    };
    db.prepare(
      `INSERT INTO loans_obligations (id, business_id, lender_name, principal_rial, monthly_installment_rial, remaining_installments, next_due_date_iso, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      loan.id, loan.businessId, loan.lenderName, loan.principalRial, loan.monthlyInstallmentRial,
      loan.remainingInstallments, loan.nextDueDateIso, loan.notes ?? '', loan.createdAt
    );
    postEntry(db, actor, {
      id: `jrn_loan_${loan.id}`,
      dateIso,
      referenceType: 'loan',
      referenceId: loan.id,
      description: `${existing ? 'مانده افتتاحیه وام' : 'دریافت وام'} از «${lenderName}»`,
      lines: [line(debitAccount, balance, 0), line('2300', 0, balance)],
    });
    audit(db, actor, {
      action: 'ثبت تسهیلات و قسط',
      targetType: 'loan',
      targetId: loan.id,
      summary: `ثبت تسهیلات «${lenderName}» با ماندهٔ اصل ${formatToman(balance)} (${remaining} قسط ${formatToman(installment)})`,
      after: loan,
    });
    return { loan };
  });
}

interface LoanRow {
  lender_name: string;
  principal_rial: number;
  remaining_installments: number;
  next_due_date_iso: string;
}

function loanRow(db: DatabaseSync, actor: LifecycleActor, loanId: string): LoanRow {
  const row = db
    .prepare('SELECT lender_name, principal_rial, remaining_installments, next_due_date_iso FROM loans_obligations WHERE id = ? AND business_id = ?')
    .get(loanId, actor.businessId) as LoanRow | undefined;
  if (!row) throw new HttpServiceError(404, 'وام یافت نشد.');
  return row;
}

/** Puts a loan that was saved before loans had entries on the books, with the debt the person says is left. */
export function postLoanOpeningTx(db: DatabaseSync, actor: LifecycleActor, loanId: string, balanceRial: unknown): { journalEntryId: string } {
  return runInTransaction(db, () => {
    const row = loanRow(db, actor, loanId);
    if (bookBalance(db, actor.businessId, 'loan', loanId) !== undefined) throw new HttpServiceError(409, 'این وام پیش‌تر در دفتر ثبت شده است.');
    const balance = wholeNumber(balanceRial, 1, 'ماندهٔ اصل وام را که هنوز بدهکارید وارد کنید.');
    if (balance > row.principal_rial) throw new HttpServiceError(400, 'ماندهٔ اصل وام از خود وام بیشتر است.');
    const journalEntryId = newId('jrn_loan_open');
    postEntry(db, actor, {
      id: journalEntryId,
      dateIso: todayIsoDate(),
      referenceType: 'loan',
      referenceId: loanId,
      description: `مانده افتتاحیه وام از «${row.lender_name}»`,
      lines: [line('3100', balance, 0), line('2300', 0, balance)],
    });
    audit(db, actor, {
      action: 'ثبت وام قدیمی در دفتر',
      targetType: 'loan',
      targetId: loanId,
      summary: `ماندهٔ وام «${row.lender_name}» به مبلغ ${formatToman(balance)} به‌عنوان مانده افتتاحیه در دفتر ثبت شد`,
    });
    return { journalEntryId };
  });
}

/** The same day one Jalali month later, or the last day of a shorter month. */
function nextJalaliMonthIso(dateIso: string): string {
  const { jy, jm, jd } = toJalali(dateIso);
  const [year, month] = jm === 12 ? [jy + 1, 1] : [jy, jm + 1];
  return jalaliToIsoDate(year, month, Math.min(jd, jalaliMonthLength(year, month)));
}

/** One instalment: its principal lowers the debt, its interest is a cost, and both leave the cash box or the bank. */
export function payLoanInstalmentTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  loanId: string,
  input: Record<string, unknown>
): { journalEntryId: string; balanceRial: number; remainingInstallments: number; nextDueDateIso: string } {
  return runInTransaction(db, () => {
    const row = loanRow(db, actor, loanId);
    const owed = bookBalance(db, actor.businessId, 'loan', loanId);
    if (owed === undefined) throw new HttpServiceError(409, 'این وام هنوز در دفتر ثبت نشده است؛ اول ماندهٔ آن را ثبت کنید.');
    const principal = wholeNumber(input.principalRial, 0, 'سهم اصل وام در این قسط خوانا نیست.');
    const interest = wholeNumber(input.interestRial ?? 0, 0, 'سود و کارمزد این قسط خوانا نیست.');
    if (principal + interest <= 0) throw new HttpServiceError(400, 'مبلغ قسط را وارد کنید.');
    if (input.expectedBalanceRial !== undefined && input.expectedBalanceRial !== owed) {
      throw new HttpServiceError(409, `ماندهٔ این وام اکنون ${formatToman(owed)} است؛ شاید همین قسط ثبت شده باشد. صفحه را تازه کنید.`);
    }
    if (principal > owed) throw new HttpServiceError(400, `اصل این قسط از ماندهٔ وام (${formatToman(owed)}) بیشتر است.`);
    const account = cashAccount(input.source, 'مشخص کنید قسط از صندوق پرداخت شده است یا بانک.');
    const dateIso = resolveActionDateIso(input.dateIso as string | undefined);

    const journalEntryId = newId('jrn_loan_pay');
    postEntry(db, actor, {
      id: journalEntryId,
      dateIso,
      referenceType: 'loan',
      referenceId: loanId,
      description: `پرداخت قسط وام «${row.lender_name}» به تاریخ ${jalaliDateLabel(dateIso)}`,
      lines: [
        ...(principal > 0 ? [line('2300', principal, 0)] : []),
        ...(interest > 0 ? [line('6100', interest, 0, 'سود و کارمزد وام')] : []),
        line(account, 0, principal + interest),
      ],
    });
    const balanceRial = owed - principal;
    const remainingInstallments = balanceRial === 0 ? 0 : Math.max(0, row.remaining_installments - 1);
    const nextDueDateIso =
      remainingInstallments > 0 && isIsoDate(row.next_due_date_iso) ? nextJalaliMonthIso(row.next_due_date_iso) : row.next_due_date_iso;
    db.prepare('UPDATE loans_obligations SET remaining_installments = ?, next_due_date_iso = ? WHERE id = ? AND business_id = ?').run(
      remainingInstallments, nextDueDateIso, loanId, actor.businessId
    );
    audit(db, actor, {
      action: 'پرداخت قسط وام',
      targetType: 'loan',
      targetId: loanId,
      summary: `قسط «${row.lender_name}»: اصل ${formatToman(principal)}، سود و کارمزد ${formatToman(interest)}؛ ماندهٔ اصل ${formatToman(balanceRial)}`,
      after: { journalEntryId, principalRial: principal, interestRial: interest, balanceRial },
    });
    return { journalEntryId, balanceRial, remainingInstallments, nextDueDateIso };
  });
}
