import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { InventoryValuationMethod } from '../../src/engine/types.ts';
import { hashPassword } from '../auth.ts';
import { ensureDefaultPoliciesAndPods, insertAuditLogRow } from '../db.ts';
import { runInTransaction } from './transaction.ts';
import { normalizeLoginName } from './userManagementService.ts';

export interface RegisterBusinessInput {
  businessName: unknown;
  tradeSegment?: unknown;
  ownerName: unknown;
  phoneOrEmail: unknown;
  password: unknown;
}

export interface RegisteredOwner {
  userId: string;
  businessId: string;
  name: string;
  phoneOrEmail: string;
  role: 'owner';
}

/**
 * Whether someone who has not signed in may register a business: only the first one of an installation.
 * A hosted service that takes sign-ups from the public sets BERIS_OPEN_REGISTRATION=1.
 */
export function isRegistrationOpen(db: DatabaseSync): boolean {
  if (process.env.BERIS_OPEN_REGISTRATION === '1') return true;
  return db.prepare('SELECT 1 FROM businesses LIMIT 1').get() === undefined;
}

/** A new empty business with its owner account and the owner's default policy. The caller validates the input. */
export function registerBusinessTx(db: DatabaseSync, input: RegisterBusinessInput): RegisteredOwner {
  const nowIso = new Date().toISOString();
  const name = String(input.businessName).trim();
  const owner: RegisteredOwner = {
    userId: `usr_${randomUUID()}`,
    businessId: `biz_${randomUUID()}`,
    name: String(input.ownerName).trim(),
    phoneOrEmail: normalizeLoginName(input.phoneOrEmail),
    role: 'owner',
  };
  const settings = {
    enableMoadianPrep: false,
    defaultTaxRateBps: 0,
    lockedUntilIso: null,
    currencyDisplay: 'toman',
    inventoryValuationMethod: 'weighted_avg' as InventoryValuationMethod,
  };

  runInTransaction(db, () => {
    db.prepare(
      `INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at)
       VALUES (?, ?, ?, ?, ?, 0, ?)`
    ).run(
      owner.businessId,
      name,
      String(input.tradeSegment || 'کسب‌وکار کوچک').trim(),
      owner.name,
      JSON.stringify(settings),
      nowIso
    );
    db.prepare(
      `INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at)
       VALUES (?, ?, ?, ?, ?, 'owner', ?)`
    ).run(owner.userId, owner.businessId, owner.name, owner.phoneOrEmail, hashPassword(String(input.password)), nowIso);
    insertAuditLogRow(db, {
      businessId: owner.businessId,
      userId: owner.userId,
      userName: owner.name,
      userRole: 'owner',
      action: 'ایجاد کسب‌وکار جدید',
      targetType: 'business',
      targetId: owner.businessId,
      summary: `کسب‌وکار «${name}» ایجاد شد`,
    });
    ensureDefaultPoliciesAndPods(db, owner.businessId);
  });
  return owner;
}
