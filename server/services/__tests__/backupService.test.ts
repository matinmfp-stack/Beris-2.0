import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type * as DbModule from '../../db.ts';

// db.ts opens <cwd>/data/business.db on import; from a throw-away folder the real one is never touched.
const home = process.cwd();
process.chdir(fs.mkdtempSync(path.join(os.tmpdir(), 'beris-backup-')));
let dbModule: typeof DbModule;
try {
  dbModule = await import('../../db.ts');
} finally {
  process.chdir(home);
}
const { db, initDatabase } = dbModule;
const { verifyPassword } = await import('../../auth.ts');
const { MIGRATIONS, runMigrations } = await import('../../migrations.ts');
const { createBackup, NOT_IN_BACKUP, restoreBackupTx } = await import('../backupService.ts');

initDatabase();
const BIZ = 'biz_medical';
const ownerId = (db.prepare("SELECT id FROM users WHERE business_id = ? AND role = 'owner'").get(BIZ) as { id: string }).id;
const LOGIN = { password: 'restored-1' };

const freshDb = (upTo = Infinity) => {
  const fresh = new DatabaseSync(':memory:');
  runMigrations(fresh, MIGRATIONS.filter((m) => m.id <= upTo));
  return fresh;
};
const tables = (source: DatabaseSync) =>
  (source.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as Array<{ name: string }>).map((t) => t.name);
const rows = (source: DatabaseSync, table: string) =>
  (source.prepare(`SELECT * FROM ${table} WHERE ${table === 'businesses' ? 'id' : 'business_id'} = ?`).all(BIZ) as object[])
    .map((row) => JSON.stringify(Object.entries(row).sort()))
    .sort();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const edited = (file: Buffer, change: (content: any) => void): Buffer => {
  const content = JSON.parse(gunzipSync(file).toString('utf8'));
  change(content);
  return gzipSync(JSON.stringify(content));
};

describe('a full backup', () => {
  it('brings every row of every table of the business back in an empty installation', () => {
    const target = freshDb();
    const result = restoreBackupTx(target, createBackup(db, { businessId: BIZ, userId: ownerId }), LOGIN);
    expect(result).toMatchObject({ businessId: BIZ, userId: ownerId });

    const compared = tables(db).filter((t) => !NOT_IN_BACKUP.has(t) && !['users', 'businesses', 'audit_logs'].includes(t));
    let total = 0;
    for (const table of compared) {
      const before = rows(db, table);
      total += before.length;
      expect(rows(target, table), table).toEqual(before);
    }
    expect(total).toBeGreaterThan(50);
    expect(rows(target, 'users')).toHaveLength(rows(db, 'users').length);
    // The old trail is whole, and the restore itself is one more line in it.
    expect(rows(target, 'audit_logs')).toHaveLength(rows(db, 'audit_logs').length + 1);
  });

  it('leaves out only what it names: every other table belongs to a business', () => {
    for (const table of tables(db)) {
      const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);
      if (!NOT_IN_BACKUP.has(table) && table !== 'businesses') expect(columns, table).toContain('business_id');
    }
  });

  it('holds no password and no row of another business', () => {
    const text = gunzipSync(createBackup(db, { businessId: BIZ, userId: ownerId })).toString('utf8');
    for (const { password_hash } of db.prepare('SELECT password_hash FROM users').all() as Array<{ password_hash: string }>) {
      expect(text.includes(password_hash)).toBe(false);
    }
    expect(text).not.toContain('"biz_bahar"');
  });

  it("holds the exporting person's own conversations with the assistant, not those of others", () => {
    const add = (id: string, userId: string) =>
      db.prepare(
        `INSERT INTO ai_assistant_conversations (id, business_id, user_id, title, created_at_iso, updated_at_iso) VALUES (?, ?, ?, ?, '2026-01-01', '2026-01-01')`
      ).run(id, BIZ, userId, `گفتگوی ${id}`);
    add('conv_mine', ownerId);
    add('conv_other', 'usr_someone_else');
    const target = freshDb();
    restoreBackupTx(target, createBackup(db, { businessId: BIZ, userId: ownerId }), LOGIN);
    expect(target.prepare('SELECT id FROM ai_assistant_conversations').all().map((r) => r.id)).toEqual(['conv_mine']);
    db.prepare("DELETE FROM ai_assistant_conversations WHERE id IN ('conv_mine', 'conv_other')").run();
  });
});

describe('files sent in conversations', () => {
  it('are in a backup by name and message, and not by their bytes', () => {
    db.prepare(
      `INSERT INTO collab_files (id, business_id, conversation_id, message_id, uploader_user_id, name, size, mime, kind, chunk_count, status, created_at_iso)
       VALUES ('f_backup', ?, 'cv_any', 'msg_any', ?, 'بار.png', 5, 'image/png', 'image', 1, 'ready', '2026-01-01')`
    ).run(BIZ, ownerId);
    db.prepare("INSERT INTO collab_file_chunks (file_id, business_id, idx, bytes) VALUES ('f_backup', ?, 0, ?)").run(BIZ, new Uint8Array([1, 2, 3, 4, 5]));
    try {
      const file = createBackup(db, { businessId: BIZ, userId: ownerId });
      const content = JSON.parse(gunzipSync(file).toString('utf8')) as { tables: Record<string, { rows: unknown[] }> };
      expect(Object.keys(content.tables)).not.toContain('collab_file_chunks');
      expect(content.tables.collab_files.rows).toHaveLength(1);

      const target = freshDb();
      restoreBackupTx(target, file, LOGIN);
      expect(target.prepare('SELECT id, name FROM collab_files').all()).toEqual([{ id: 'f_backup', name: 'بار.png' }]);
      expect((target.prepare('SELECT COUNT(*) AS n FROM collab_file_chunks').get() as { n: number }).n).toBe(0);
      // A file that claims to carry bytes was not made by this program.
      const withBytes = edited(file, (c) => { c.tables.collab_file_chunks = { columns: ['file_id', 'business_id', 'idx', 'bytes'], rows: [['f_backup', BIZ, 0, 'x']] }; c.checksum = createHash('sha256').update(JSON.stringify(c.tables)).digest('hex'); });
      expect(() => restoreBackupTx(freshDb(), withBytes, LOGIN)).toThrow(/خراب یا ناقص/);
    } finally {
      db.prepare("DELETE FROM collab_file_chunks WHERE file_id = 'f_backup'").run();
      db.prepare("DELETE FROM collab_files WHERE id = 'f_backup'").run();
    }
  });
});

describe('restoring', () => {
  const file = createBackup(db, { businessId: BIZ, userId: ownerId });
  const refused = (target: DatabaseSync, content: Buffer, message: RegExp) => {
    const before = (target.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c;
    expect(() => restoreBackupTx(target, content, LOGIN)).toThrow(message);
    expect((target.prepare('SELECT COUNT(*) AS c FROM users').get() as { c: number }).c).toBe(before);
  };

  it('gives the owner the new password and lets nobody else in until the owner sets one for them', () => {
    const target = freshDb();
    restoreBackupTx(target, file, LOGIN);
    const users = target.prepare('SELECT id, password_hash FROM users').all() as Array<{ id: string; password_hash: string }>;
    for (const u of users) {
      expect(u.password_hash.length).toBeGreaterThan(20);
      expect(verifyPassword('restored-1', u.password_hash)).toBe(u.id === ownerId);
      expect(verifyPassword('', u.password_hash)).toBe(false);
    }
    expect(target.prepare('SELECT demo_unlocked FROM businesses').get()?.demo_unlocked).toBe(0);
  });

  it('never writes over a business that is already here', () => {
    const target = freshDb();
    restoreBackupTx(target, file, LOGIN);
    refused(target, file, /همین حالا در این برنامه هست/);
  });

  it('refuses a damaged, changed or foreign file and a short password, and leaves nothing behind', () => {
    const target = freshDb();
    refused(target, file.subarray(0, file.length - 200), /خراب|ناقص/);
    refused(target, Buffer.from('{"business":{}}'), /پشتیبان بریس نیست/);
    refused(target, edited(file, (c) => { c.tables.products.rows.pop(); }), /خراب|ناقص/);
    refused(target, edited(file, (c) => { c.migrations.push('999_from_the_future'); }), /نسخهٔ تازه‌تر/);
    expect(() => restoreBackupTx(target, file, { password: 'abc' })).toThrow(/۶ کاراکتر/);
    expect(tables(target).filter((t) => t !== 'schema_migrations').map((t) => target.prepare(`SELECT COUNT(*) AS c FROM ${t}`).get()?.c)).not.toContain(1);
  });

  it('refuses rows of another business, unknown columns and ids that belong to someone else here', () => {
    const resealed = (change: (c: { tables: Record<string, { columns: string[]; rows: unknown[][] }>; checksum: string }) => void) =>
      edited(file, (c) => {
        change(c);
        c.checksum = createHash('sha256').update(JSON.stringify(c.tables)).digest('hex');
      });
    const target = freshDb();
    refused(target, resealed((c) => { const t = c.tables.parties; t.rows[0][t.columns.indexOf('business_id')] = 'biz_other'; }), /خراب|ناقص/);
    refused(target, resealed((c) => { c.tables.parties.columns[1] = 'id) SELECT 1; --'; }), /خراب|ناقص/);
    refused(target, resealed((c) => { c.tables.user_sessions = { columns: ['business_id'], rows: [] }; }), /خراب|ناقص/);
    target.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_here', 'x', 'x', 'x', '{}', 0, '2026-01-01')").run();
    target.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES (?, 'biz_here', 'x', '1', 'x', 'owner', '2026-01-01')").run(ownerId);
    refused(target, file, /کسب‌وکار دیگری/);
    expect(target.prepare('SELECT COUNT(*) AS c FROM businesses').get()?.c).toBe(1);
  });

  it('reads the file also when the browser unpacked it while downloading', () => {
    expect(restoreBackupTx(freshDb(), gunzipSync(file), LOGIN).businessId).toBe(BIZ);
  });

  it('brings a file of an older version up to date with the same steps as a real update', () => {
    // 049 takes the advances already deducted by a payroll off the employee's balance.
    const old = freshDb(48);
    old.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_old', 'قدیمی', 'x', 'م', '{}', 0, '2026-01-01')").run();
    old.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_old', 'biz_old', 'م', '0900', 'x', 'owner', '2026-01-01')").run();
    old.prepare("INSERT INTO employees (id, business_id, full_name, role_title, phone, base_salary_rial, advances_rial, hire_date_iso, created_at) VALUES ('emp_1', 'biz_old', 'ک', 'x', '0', 5000000, 1000000, '2026-01-01', '2026-01-01')").run();
    const lines = JSON.stringify([{ employeeId: 'emp_1', baseSalaryRial: 5_000_000, advanceDeductionRial: 400_000, taxAndInsuranceEstimateRial: 0, netPayableRial: 4_600_000 }]);
    old.prepare("INSERT INTO payroll_runs (id, business_id, period_jalali, status, policy_disclaimer_fa, lines_json, created_by, created_at, updated_at) VALUES ('pay_1', 'biz_old', '1404-10', 'posted', '', ?, 'u_old', '2026-01-01', '2026-01-01')").run(lines);
    const target = freshDb();
    const result = restoreBackupTx(target, createBackup(old, { businessId: 'biz_old', userId: 'u_old' }), LOGIN);
    expect(result.businessId).toBe('biz_old');
    expect(target.prepare('SELECT advances_rial FROM employees').get()?.advances_rial).toBe(600_000);
    expect(target.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get()?.c).toBe(MIGRATIONS.length);
  });
});
