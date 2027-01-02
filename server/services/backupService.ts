import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { gunzipSync, gzipSync } from 'node:zlib';
import { hashPassword } from '../auth.ts';
import { insertAuditLogRow } from '../db.ts';
import { MIGRATIONS, runMigrations } from '../migrations.ts';
import { tablesOfClass } from './dataClasses.ts';
import { HttpServiceError } from './invoiceLifecycleService.ts';
import { runInTransaction } from './transaction.ts';
import { assertPassword } from './userManagementService.ts';

const FORMAT = 'beris-full-backup';
const MAX_UNPACKED_BYTES = 400 * 1024 * 1024;

/** Everything else is in the file. These hold no business data: sign-ins, retry answers and bookkeeping of the app itself. */
export const NOT_IN_BACKUP = new Set(tablesOfClass('system'));
/**
 * The bytes of files sent in conversations. They are not text and can be many times the size of all the
 * rest, so a backup holds which files there were (name, size, message) and not the files themselves;
 * the backup screen says so, and a file whose bytes are not here answers "not in this installation".
 */
export const BYTES_NOT_IN_BACKUP = new Set(['collab_file_chunks']);
/** What a person and the assistant told each other is theirs, so a backup holds only what belongs to whoever made it. */
export const PRIVATE_TO_USER = new Set(tablesOfClass('private_personal'));
/**
 * What a few colleagues write to each other is read by them alone, so a backup holds such a
 * conversation (its row, people, messages, earlier texts, read marks, reactions, pins and file rows) only when whoever
 * makes the backup is one of its people. Each table is named here with the way to its conversation.
 */
export const OF_A_CONVERSATION: Readonly<Record<string, string>> = {
  conversations: 'id',
  conversation_members: 'conversation_id',
  conversation_messages: 'conversation_id',
  conversation_reads: 'conversation_id',
  conversation_reactions: 'conversation_id',
  conversation_pins: 'conversation_id',
  collab_files: 'conversation_id',
  // An earlier text belongs to the conversation it was said in; one that names none was said where its message is.
  conversation_message_revisions:
    'COALESCE(conversation_message_revisions.conversation_id, (SELECT m.conversation_id FROM conversation_messages m WHERE m.id = conversation_message_revisions.message_id))',
};

interface TableContent {
  columns: string[];
  rows: SQLInputValue[][];
}
interface BackupFile {
  format: string;
  createdAtIso: string;
  businessId: string;
  businessName: string;
  migrations: string[];
  checksum: string;
  tables: Record<string, TableContent>;
}

export interface RestoreResult {
  businessId: string;
  businessName: string;
  userId: string;
  ownerName: string;
  phoneOrEmail: string;
  /** When the file was made; anything recorded later is not in it. */
  backupCreatedAtIso: string;
  counts: { invoices: number; parties: number; products: number; journalEntries: number };
}

const tableNames = (db: DatabaseSync): string[] =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{ name: string }>)
    .map((t) => t.name)
    .filter((name) => !NOT_IN_BACKUP.has(name) && !BYTES_NOT_IN_BACKUP.has(name));
const columnNames = (db: DatabaseSync, table: string): string[] =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
const ownerColumn = (table: string): string => (table === 'businesses' ? 'id' : 'business_id');
const checksumOf = (tables: unknown): string => createHash('sha256').update(JSON.stringify(tables)).digest('hex');

function readTable(db: DatabaseSync, table: string, businessId: string, userId?: string): TableContent {
  const columns = columnNames(db, table);
  const mine = userId !== undefined && PRIVATE_TO_USER.has(table);
  const conversation = userId !== undefined ? OF_A_CONVERSATION[table] : undefined;
  const theirs = conversation
    ? ` AND (${conversation} NOT IN (SELECT id FROM conversations WHERE business_id = ? AND kind = 'direct')
          OR ${conversation} IN (SELECT conversation_id FROM conversation_members WHERE business_id = ? AND user_id = ?))`
    : '';
  const found = db
    .prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE ${ownerColumn(table)} = ?${mine ? ' AND user_id = ?' : ''}${theirs}`)
    .all(...(mine ? [businessId, userId] : [businessId]), ...(conversation ? [businessId, businessId, userId as string] : [])) as Array<
    Record<string, SQLInputValue>
  >;
  return { columns, rows: found.map((row) => columns.map((c) => (table === 'users' && c === 'password_hash' ? '' : row[c]))) };
}

/** Every row of one business, packed. No password is in it, yet whoever has the file can read all the accounts. */
export function createBackup(db: DatabaseSync, input: { businessId: string; userId: string }): Buffer {
  const business = db.prepare('SELECT name FROM businesses WHERE id = ?').get(input.businessId) as { name: string } | undefined;
  if (!business) throw new HttpServiceError(404, 'کسب‌وکار یافت نشد.');
  const tables: Record<string, TableContent> = {};
  for (const table of tableNames(db)) tables[table] = readTable(db, table, input.businessId, input.userId);
  const file: BackupFile = {
    format: FORMAT,
    createdAtIso: new Date().toISOString(),
    businessId: input.businessId,
    businessName: business.name,
    migrations: (db.prepare('SELECT name FROM schema_migrations ORDER BY id').all() as Array<{ name: string }>).map((m) => m.name),
    checksum: checksumOf(tables),
    tables,
  };
  return gzipSync(JSON.stringify(file));
}

function damaged(): never {
  throw new HttpServiceError(400, 'فایل پشتیبان خراب یا ناقص است؛ چیزی وارد نشد. فایل را دوباره از محل نگهداری‌اش کپی کنید.');
}

function parseBackup(content: Buffer): BackupFile {
  let text: string;
  try {
    // Some browsers unpack a .gz while downloading it.
    const packed = content[0] === 0x1f && content[1] === 0x8b;
    text = (packed ? gunzipSync(content, { maxOutputLength: MAX_UNPACKED_BYTES }) : content).toString('utf8');
  } catch {
    return damaged();
  }
  let file: BackupFile;
  try {
    file = JSON.parse(text) as BackupFile;
  } catch {
    return damaged();
  }
  if (file?.format !== FORMAT) throw new HttpServiceError(400, 'این فایل، پشتیبان بریس نیست.');
  if (!file.tables || typeof file.tables !== 'object' || !Array.isArray(file.migrations) || checksumOf(file.tables) !== file.checksum) {
    return damaged();
  }
  return file;
}

/** Puts rows into tables that exist, under columns that exist, and only for the business the file is about. */
function insertTables(db: DatabaseSync, tables: Record<string, TableContent>, businessId: string): void {
  const known = new Set(tableNames(db));
  runInTransaction(db, () => {
    // A conversation and its messages refer to each other; the order of tables must not matter.
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const [table, { columns, rows }] of Object.entries(tables)) {
      if (!known.has(table)) damaged();
      const existing = new Set(columnNames(db, table));
      const owner = columns.indexOf(ownerColumn(table));
      if (owner < 0 || columns.some((c) => !existing.has(c))) damaged();
      const insert = db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`);
      for (const row of rows) {
        if (row.length !== columns.length || row[owner] !== businessId) damaged();
        insert.run(...row);
      }
    }
  });
}

/**
 * Brings a backed-up business into an installation that does not have it. The file is first put in a
 * temporary database of the version that made it and updated there by the same steps as a real update, so
 * a bad or old file never touches the live one. A business that is already here is never written over:
 * that would delete what was posted since.
 */
export function restoreBackupTx(db: DatabaseSync, content: Buffer, input: { password: unknown }): RestoreResult {
  const password = assertPassword(input.password);
  const file = parseBackup(content);
  const steps = MIGRATIONS.slice(0, file.migrations.length);
  if (steps.length !== file.migrations.length || steps.some((m, i) => m.name !== file.migrations[i])) {
    throw new HttpServiceError(400, 'این پشتیبان با نسخهٔ تازه‌تر برنامه ساخته شده است. اول برنامه را به‌روز کنید.');
  }
  const { businessId } = file;
  if (db.prepare('SELECT 1 FROM businesses WHERE id = ?').get(businessId)) {
    throw new HttpServiceError(409, 'این کسب‌وکار همین حالا در این برنامه هست. بازگردانی روی اطلاعات موجود نمی‌نویسد و چیزی عوض نشد.');
  }

  const staging = new DatabaseSync(':memory:');
  try {
    runMigrations(staging, steps);
    try {
      insertTables(staging, file.tables, businessId);
    } catch (err) {
      if (err instanceof HttpServiceError) throw err;
      damaged();
    }
    runMigrations(staging);

    const business = staging.prepare('SELECT name FROM businesses WHERE id = ?').get(businessId) as { name: string } | undefined;
    const owner = staging
      .prepare("SELECT id, name, phone_or_email FROM users WHERE business_id = ? AND role = 'owner' ORDER BY created_at, id LIMIT 1")
      .get(businessId) as { id: string; name: string; phone_or_email: string } | undefined;
    if (!business || !owner) return damaged();
    // Nobody's old password comes back: the owner chooses one now, and sets one for each of the others.
    staging.prepare('UPDATE users SET password_hash = ?').run(hashPassword(randomUUID()));
    staging.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(password), owner.id);
    staging.prepare('UPDATE businesses SET demo_unlocked = 0').run();

    const ready: Record<string, TableContent> = {};
    for (const table of tableNames(staging)) {
      const columns = columnNames(staging, table);
      const found = staging.prepare(`SELECT ${columns.join(', ')} FROM ${table} WHERE ${ownerColumn(table)} = ?`).all(businessId) as Array<Record<string, SQLInputValue>>;
      ready[table] = { columns, rows: found.map((row) => columns.map((c) => row[c])) };
    }
    const count = (table: string): number => ready[table].rows.length;
    runInTransaction(db, () => {
      try {
        insertTables(db, ready, businessId);
      } catch (err) {
        if (err instanceof HttpServiceError) throw err;
        throw new HttpServiceError(409, 'بخشی از اطلاعات این پشتیبان با کسب‌وکار دیگری در همین برنامه یکی است؛ چیزی وارد نشد.');
      }
      insertAuditLogRow(db, {
        businessId,
        userId: owner.id,
        userName: owner.name,
        userRole: 'owner',
        action: 'بازگردانی از پشتیبان',
        targetType: 'backup',
        targetId: businessId,
        summary: `کسب‌وکار از پشتیبان ${file.createdAtIso} بازگردانده شد`,
      });
    });
    return {
      businessId,
      businessName: business.name,
      userId: owner.id,
      ownerName: owner.name,
      phoneOrEmail: owner.phone_or_email,
      backupCreatedAtIso: file.createdAtIso,
      counts: {
        invoices: count('invoices'),
        parties: count('parties'),
        products: count('products'),
        journalEntries: count('journal_entries'),
      },
    };
  } finally {
    staging.close();
  }
}
