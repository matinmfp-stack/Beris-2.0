import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { docKindLabelFa } from '../../src/engine/auditText.ts';
import { INVOICE_TYPE_FA } from '../../src/engine/invoiceEffect.ts';
import type { InvoiceType, UserRole } from '../../src/engine/types.ts';
import { conversationIdOfRecord, recordOfConversation, type ConversationPerson, type RecordRef } from '../../src/types/conversations.ts';
import { resolveEffectiveAuthContext } from './authorizationService.ts';
import type { LifecycleActor } from './invoiceLifecycleService.ts';
import { canSeeInvoice, canSeeParty, canSeeProduct } from './recordVisibility.ts';
import { visibleWorkTasks } from './workCenterService.ts';

/**
 * The conversation of one record: a customer or supplier, an invoice, a product, a task.
 *
 *  - Whoever may see the record reads and writes its conversation, and nobody else. The question is
 *    the record's own (the rules of the workspace and of the task list) and is asked at every call,
 *    so a person who loses the record loses its conversation with it, and gets it back with it.
 *  - It gives no way to the record: nothing here reads an amount, a stock figure or a phone number.
 *  - Being told is narrower than being allowed: a person is told of what is said about a record once
 *    they write there, are named there, or the record is theirs (its seller, its maker, the one a task
 *    is given to). Everybody else who may see the record finds the conversation on the record.
 *
 * Nothing here decides who is calling; the conversation service has resolved that.
 */

/** What a conversation needs of a record its reader may see. */
export interface SeenRecord {
  label: string;
  /** What kind of thing it is, in a word for the screen. */
  what: string;
  /** The people the record belongs to. */
  owners: string[];
}

/** How many followed conversations are looked at for one person: the ones said in latest. */
const FOLLOWED_MAX = 60;

const actorOf = (ctx: EffectivePermissionContext): LifecycleActor => ({
  userId: ctx.userId,
  businessId: ctx.businessId,
  name: '',
  role: ctx.baseUserRole,
});

function seenOne(db: DatabaseSync, ctx: EffectivePermissionContext, ref: RecordRef): SeenRecord | null {
  if (ref.type === 'party') {
    const row = db
      .prepare('SELECT name, type, assigned_salesperson_id AS seller FROM parties WHERE id = ? AND business_id = ?')
      .get(ref.id, ctx.businessId) as { name: string; type: string; seller: string | null } | undefined;
    if (!row || !canSeeParty(ctx, { type: row.type, assignedSalespersonId: row.seller })) return null;
    const what = row.type === 'both' ? 'مشتری و تأمین‌کننده' : row.type === 'supplier' ? 'تأمین‌کننده' : 'مشتری';
    return { label: row.name, what, owners: row.seller ? [row.seller] : [] };
  }
  if (ref.type === 'invoice') {
    const row = db
      .prepare(
        `SELECT i.number, i.type, i.doc_kind, i.party_id, i.party_name, i.created_by,
                json_extract(i.data_json, '$.warehouseId') AS warehouse_id, p.assigned_salesperson_id AS seller
         FROM invoices i LEFT JOIN parties p ON p.id = i.party_id AND p.business_id = i.business_id
         WHERE i.id = ? AND i.business_id = ?`
      )
      .get(ref.id, ctx.businessId) as
      | { number: string; type: InvoiceType; doc_kind: string; party_id: string; party_name: string; created_by: string; warehouse_id: string | null; seller: string | null }
      | undefined;
    if (!row) return null;
    const facts = { type: row.type, createdBy: row.created_by, partyId: row.party_id, warehouseId: row.warehouse_id ?? undefined };
    if (!canSeeInvoice(ctx, facts, () => row.seller === ctx.userId)) return null;
    const kind = row.doc_kind === 'invoice' ? (INVOICE_TYPE_FA[row.type] ?? 'فاکتور') : docKindLabelFa(row.doc_kind);
    return { label: `${kind} ${row.number}، ${row.party_name}`, what: 'فاکتور', owners: [row.created_by] };
  }
  if (ref.type === 'product') {
    const row = db.prepare('SELECT name, kind FROM products WHERE id = ? AND business_id = ?').get(ref.id, ctx.businessId) as
      | { name: string; kind: string }
      | undefined;
    return row && canSeeProduct(ctx) ? { label: row.name, what: row.kind === 'service' ? 'خدمت' : 'کالا', owners: [] } : null;
  }
  return null;
}

/** Those of these records that are of this business and that this person may see, by the id of their conversation. */
export function seenRecords(db: DatabaseSync, ctx: EffectivePermissionContext, refs: readonly RecordRef[]): Map<string, SeenRecord> {
  const seen = new Map<string, SeenRecord>();
  if (!ctx.active) return seen;
  const tasks = visibleWorkTasks(db, actorOf(ctx), refs.filter((ref) => ref.type === 'task').map((ref) => ref.id));
  for (const ref of refs) {
    const task = ref.type === 'task' ? tasks.get(ref.id) : undefined;
    const record = task
      ? {
          label: task.title,
          what: 'وظیفه',
          // Its maker, its holder, and the collaborators and watchers put on it.
          owners: [task.creatorId, task.assigneeId, ...task.people.map((p) => p.userId)].filter(
            (id): id is string => typeof id === 'string' && id !== ''
          ),
        }
      : seenOne(db, ctx, ref);
    if (record) seen.set(conversationIdOfRecord(ref.type, ref.id), record);
  }
  return seen;
}

export const seenRecord = (db: DatabaseSync, ctx: EffectivePermissionContext, ref: RecordRef): SeenRecord | null =>
  seenRecords(db, ctx, [ref]).get(conversationIdOfRecord(ref.type, ref.id)) ?? null;

const WORKING_SQL = `SELECT u.id, u.name, u.role FROM users u
   LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
   WHERE u.business_id = ? AND COALESCE(p.active, 1) = 1`;

/** Those of these people, or of everybody, whose account is on and who may see the record. */
function whoSees(db: DatabaseSync, businessId: string, ref: RecordRef, only?: readonly string[]): ConversationPerson[] {
  const rows = (
    only
      ? only.map((id) => db.prepare(`${WORKING_SQL} AND u.id = ?`).get(businessId, id))
      : db.prepare(`${WORKING_SQL} ORDER BY u.rowid`).all(businessId)
  ) as Array<{ id: string; name: string; role: UserRole } | undefined>;
  return rows
    .filter((u): u is { id: string; name: string; role: UserRole } => u !== undefined)
    .filter((u) => seenRecord(db, resolveEffectiveAuthContext(db, { userId: u.id, businessId, role: u.role }), ref) !== null)
    .map((u) => ({ userId: u.id, name: u.name, active: true }));
}

/** Everybody who may read the conversation of this record now: the ones who can be named in it. */
export const recordReaders = (db: DatabaseSync, businessId: string, ref: RecordRef): ConversationPerson[] => whoSees(db, businessId, ref);

/** The record conversations this person is told about and may still read, the latest said in first. */
export function followedRecordConversations(
  db: DatabaseSync,
  ctx: EffectivePermissionContext
): Array<{ id: string; record: RecordRef & { label: string; what: string } }> {
  if (!ctx.active) return [];
  const rows = db
    .prepare(
      `SELECT c.id FROM conversations c
       JOIN conversation_members m ON m.conversation_id = c.id AND m.business_id = c.business_id
       WHERE c.business_id = ? AND c.kind = 'record' AND m.user_id = ?
       ORDER BY COALESCE(c.last_message_at_iso, c.created_at_iso) DESC, c.rowid DESC LIMIT ?`
    )
    .all(ctx.businessId, ctx.userId, FOLLOWED_MAX) as Array<{ id: string }>;
  const refs = rows.flatMap((row) => recordOfConversation(row.id) ?? []);
  const seen = seenRecords(db, ctx, refs);
  return refs.flatMap((ref) => {
    const id = conversationIdOfRecord(ref.type, ref.id);
    const record = seen.get(id);
    return record ? [{ id, record: { ...ref, label: record.label, what: record.what } }] : [];
  });
}

/**
 * After a message: its writer, the people it names and the people the record belongs to are told of
 * this conversation from now on. Somebody who comes to it this way starts at this message, not at
 * everything said before; and the record's own people are left out while they may not see it.
 */
export function followRecordConversation(
  db: DatabaseSync,
  ctx: EffectivePermissionContext,
  conv: { id: string; record: RecordRef & SeenRecord },
  message: { seq: number; mentions: readonly string[]; nowIso: string }
): void {
  const owners = whoSees(db, ctx.businessId, conv.record, conv.record.owners.filter((id) => id !== ctx.userId)).map((p) => p.userId);
  const add = db.prepare('INSERT OR IGNORE INTO conversation_members (conversation_id, business_id, user_id, added_at_iso) VALUES (?, ?, ?, ?)');
  const startHere = db.prepare(
    'INSERT OR IGNORE INTO conversation_reads (conversation_id, business_id, user_id, last_read_seq, updated_at_iso) VALUES (?, ?, ?, ?, ?)'
  );
  for (const userId of new Set([ctx.userId, ...message.mentions, ...owners])) {
    const isNew = Number(add.run(conv.id, ctx.businessId, userId, message.nowIso).changes) > 0;
    if (isNew && userId !== ctx.userId) startHere.run(conv.id, ctx.businessId, userId, message.seq - 1, message.nowIso);
  }
}
