import type { DatabaseSync } from 'node:sqlite';
import { ACCOUNT_NAMES } from '../../src/engine/accounting.ts';
import type { JournalLine } from '../../src/engine/types.ts';

/** The two accounts a person or company can have an open balance on: receivable and payable. */
export type PartyAccount = '1100' | '2100';
export type PartySplit = Record<PartyAccount, number>;

/** What the party owes the business on each account; negative is what the business owes the party there. */
export function partyAccountBalances(db: DatabaseSync, businessId: string, partyId: string): PartySplit {
  const balances: PartySplit = { '1100': 0, '2100': 0 };
  const rows = db
    .prepare('SELECT lines_json FROM journal_entries WHERE business_id = ? AND instr(lines_json, ?) > 0')
    .all(businessId, JSON.stringify(partyId)) as Array<{ lines_json: string }>;
  for (const row of rows) {
    for (const l of JSON.parse(row.lines_json) as JournalLine[]) {
      if (l.partyId !== partyId || (l.accountCode !== '1100' && l.accountCode !== '2100')) continue;
      balances[l.accountCode] += l.debitRial - l.creditRial;
    }
  }
  return balances;
}

/**
 * Which account money from or to a party settles. `decided` is the part its invoices already decide (a
 * refund of a sale return belongs to 1100, where the return was credited). Money without an invoice
 * closes what is open on the account of its direction, then on the other one, so a debt and the money
 * that pays it never stay open side by side; only what is left is an advance.
 */
export function splitPartyMoney(
  db: DatabaseSync,
  p: { businessId: string; partyId: string; direction: 'receive' | 'pay'; freeRial: number; decided?: PartySplit }
): PartySplit {
  const decided = p.decided ?? { '1100': 0, '2100': 0 };
  const split = { ...decided };
  if (p.freeRial <= 0) return split;
  const [own, other]: PartyAccount[] = p.direction === 'receive' ? ['1100', '2100'] : ['2100', '1100'];
  const sign = p.direction === 'receive' ? 1 : -1;
  const balances = partyAccountBalances(db, p.businessId, p.partyId);
  let left = p.freeRial;
  for (const code of [own, other]) {
    const part = Math.min(left, Math.max(0, sign * balances[code] - decided[code]));
    split[code] += part;
    left -= part;
  }
  split[own] += left;
  return split;
}

/** The entry lines of a split, without the accounts it does not touch. */
export function partySplitLines(partyId: string, split: PartySplit, side: 'debit' | 'credit'): JournalLine[] {
  return (['1100', '2100'] as const)
    .filter((code) => split[code] > 0)
    .map((accountCode) => ({
      accountCode,
      accountName: ACCOUNT_NAMES[accountCode],
      partyId,
      debitRial: side === 'debit' ? split[accountCode] : 0,
      creditRial: side === 'credit' ? split[accountCode] : 0,
    }));
}
