import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { runMigrations } from '../migrations.ts';
import { NOT_IN_BACKUP, PRIVATE_TO_USER } from '../services/backupService.ts';
import { DATA_CLASS, tablesOfClass } from '../services/dataClasses.ts';

/**
 * Every table holds one of four kinds of data, and the kind decides who may read it and what a backup
 * takes. A table added later must be given its kind here, or this test stops the build.
 */
const db = new DatabaseSync(':memory:');
runMigrations(db);
const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as Array<{ name: string }>).map((t) => t.name);
const columns = (table: string) => (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name);

describe('the kind of data each table holds', () => {
  it('is said for every table, and for no table that is not there', () => {
    expect(tables.filter((t) => !(t in DATA_CLASS))).toEqual([]);
    expect(Object.keys(DATA_CLASS).filter((t) => !tables.includes(t))).toEqual([]);
  });

  it('keeps every row of a business under that business', () => {
    const unowned = tables.filter((t) => DATA_CLASS[t] !== 'system' && t !== 'businesses' && !columns(t).includes('business_id'));
    expect(unowned).toEqual([]);
  });

  it('keeps what is one person’s own under that person', () => {
    expect(tablesOfClass('private_personal').length).toBeGreaterThan(0);
    expect(tablesOfClass('private_personal').filter((t) => !columns(t).includes('user_id'))).toEqual([]);
  });

  it('is what a backup goes by: nothing of the app itself, and of personal data only the maker’s own', () => {
    expect([...NOT_IN_BACKUP].sort()).toEqual(tablesOfClass('system').sort());
    expect([...PRIVATE_TO_USER].sort()).toEqual(tablesOfClass('private_personal').sort());
    expect([...PRIVATE_TO_USER].sort()).toEqual(['ai_assistant_conversations', 'ai_assistant_messages', 'ai_user_memories', 'conversation_bookmarks']);
    expect([...NOT_IN_BACKUP].sort()).toEqual(['idempotency_records', 'rate_limit_hits', 'schema_migrations', 'user_sessions']);
  });

  it('counts a work group and its people as the group’s, not as anyone’s private data', () => {
    expect(DATA_CLASS.work_pods).toBe('shared_team');
    expect(DATA_CLASS.work_space_members).toBe('shared_team');
    expect(DATA_CLASS.audit_logs).toBe('immutable_audit');
  });
});
