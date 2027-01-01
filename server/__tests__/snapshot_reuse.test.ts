import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, it } from 'vitest';
import { addMember, BIZ, seedTeamBusiness } from './helpers/teamFixture.ts';

// server/db.ts opens <cwd>/data/business.db at import time: import it from a throw-away folder.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beris-reuse-'));
const prev = process.cwd();
process.chdir(dir);
const { db, internalSnapshotOf } = await import('../db.ts').finally(() => process.chdir(prev));
const { runMigrations } = await import('../migrations.ts');
runMigrations(db);
seedTeamBusiness(db);
const owner = addMember(db, { id: 'u_owner', role: 'admin' });
const seller = addMember(db, { id: 'u_sales', role: 'sales' });
const read = (who = owner) => internalSnapshotOf(BIZ, { id: who.userId, role: who.role })!;
const nameOf = () => read().parties.find((p) => p.id === 'pty_mine')!.name;
const rename = (to: string, on = db) => on.prepare("UPDATE parties SET name = ? WHERE id = 'pty_mine'").run(to);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

it('reads the database once while nothing is written, for everybody', () => {
  expect(read().parties[0]).toBe(read(seller).parties[0]);
  expect(read().users[0]).toBe(read(seller).users[0]);
  expect([read().activeUserPolicy?.userId, read(seller).activeUserPolicy?.userId]).toEqual(['u_owner', 'u_sales']);
});

it('shows a write at once, whoever made it', () => {
  nameOf();
  rename('یک');
  expect(nameOf()).toBe('یک');
  const other = new DatabaseSync(path.join(dir, 'data', 'business.db'));
  rename('دو', other);
  other.close();
  expect(nameOf()).toBe('دو');
});

it('never keeps what a transaction wrote and took back', () => {
  db.exec('BEGIN');
  rename('موقت');
  expect(nameOf()).toBe('موقت');
  db.exec('ROLLBACK');
  expect(nameOf()).toBe('دو');
});

it('lends its rows to be read only, and gives each request lists of its own', () => {
  const one = read();
  expect(() => { one.parties[0].name = 'x'; }).toThrow(TypeError);
  expect(() => { one.business.name = 'x'; }).toThrow(TypeError);
  one.parties.reverse();
  one.parties.pop();
  expect(read().parties).toHaveLength(3);
});
