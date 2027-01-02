import type { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it } from 'vitest';
import { archiveSpaceTx, createSpaceTx, spaceSetup } from '../services/spaceService.ts';
import { addMember, makeTeamDb, NOW, type TeamActor } from './helpers/teamFixture.ts';

/**
 * What the "new group" screen needs before anything is made: who can be put in a group, which kinds this
 * person may make, what a group can be tied to, and the few groups the real shape of the business calls for.
 */
let db: DatabaseSync;
let owner: TeamActor, sales: TeamActor, sales2: TeamActor, buyer: TeamActor, keeper: TeamActor;

beforeEach(() => {
  db = makeTeamDb();
  owner = addMember(db, { id: 'u_owner', role: 'admin' });
  sales = addMember(db, { id: 'u_sales', role: 'sales' });
  sales2 = addMember(db, { id: 'u_sales2', role: 'sales' });
  buyer = addMember(db, { id: 'u_buyer', role: 'buyer' });
  keeper = addMember(db, { id: 'u_keeper', role: 'warehouse', warehouses: ['wh_b'] });
  addMember(db, { id: 'u_gone', role: 'sales', active: false });
  db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
  db.prepare("INSERT INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh_x', 'biz_x', 'انبار بیگانه', 'X', '', 1, ?)").run(NOW);
});

const names = (list: Array<{ name: string }>) => list.map((x) => x.name);

describe('who can be put in a group', () => {
  it('lists the working colleagues of this business with their job, and nothing to reach them by', () => {
    const { colleagues } = spaceSetup(db, sales);
    expect(colleagues.map((c) => c.userId).sort()).toEqual(['u_buyer', 'u_keeper', 'u_owner', 'u_sales', 'u_sales2']);
    expect(colleagues.find((c) => c.userId === 'u_keeper')).toEqual({ userId: 'u_keeper', name: 'کاربر u_keeper', role: 'warehouse' });
    expect(JSON.stringify(colleagues)).not.toContain('@t');
  });

  it('gives nothing to a person whose account is off', () => {
    db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_sales'").run();
    expect(spaceSetup(db, sales)).toEqual({ colleagues: [], kinds: [], places: [], suggestions: [] });
  });
});

describe('what this person may make', () => {
  it('offers everyone a group for one piece of work, and the standing groups only to whoever runs the business', () => {
    expect(spaceSetup(db, sales).kinds).toEqual(['project', 'temporary']);
    expect(spaceSetup(db, owner).kinds).toEqual(['team', 'department', 'branch', 'warehouse', 'project', 'temporary']);
  });

  it('shows the places a standing group can be tied to, and which already have one', () => {
    expect(spaceSetup(db, sales).places).toEqual([]);
    createSpaceTx(db, owner, { name: 'انبار ب', kind: 'warehouse', linked: { type: 'warehouse', id: 'wh_b' } });
    const { places } = spaceSetup(db, owner);
    expect(places).toEqual([
      { type: 'warehouse', id: 'wh_a', name: 'انبار الف', taken: false },
      { type: 'warehouse', id: 'wh_b', name: 'انبار ب', taken: true },
    ]);
  });
});

describe('the groups the shape of the business calls for', () => {
  it('suggests one for everyone, one for a job held by two or more, and one for each warehouse somebody keeps', () => {
    const { suggestions } = spaceSetup(db, owner);
    expect(suggestions.map((s) => [s.name, s.kind, [...s.memberUserIds].sort()])).toEqual([
      ['همهٔ همکاران', 'team', ['u_buyer', 'u_keeper', 'u_sales', 'u_sales2']],
      ['تیم فروش', 'team', ['u_sales', 'u_sales2']],
      ['انبار ب', 'warehouse', ['u_keeper']],
    ]);
    expect(suggestions[2].linked).toEqual({ type: 'warehouse', id: 'wh_b' });
    // Each says in a few words why it is there, and is told apart by a key that does not change.
    expect(suggestions.every((s) => s.why.length > 5)).toBe(true);
    expect(new Set(suggestions.map((s) => s.key)).size).toBe(3);
  });

  it('suggests nothing to a person who may not make them', () => {
    expect(spaceSetup(db, sales).suggestions).toEqual([]);
    expect(spaceSetup(db, keeper).suggestions).toEqual([]);
  });

  it('does not suggest a one-person team, nor a warehouse nobody is named for', () => {
    const suggested = names(spaceSetup(db, owner).suggestions);
    expect(suggested).not.toContain('تیم خرید');
    expect(suggested).not.toContain('انبار الف');
  });

  it('drops a suggestion once the group is made, and keeps it dropped after the group is closed', () => {
    const [everyone, , warehouse] = spaceSetup(db, owner).suggestions;
    const made = createSpaceTx(db, owner, { name: warehouse.name, kind: warehouse.kind, linked: warehouse.linked, memberUserIds: warehouse.memberUserIds, originKey: warehouse.key });
    expect(made.members.map((m) => m.userId).sort()).toEqual(['u_keeper', 'u_owner']);
    expect(names(spaceSetup(db, owner).suggestions)).toEqual(['همهٔ همکاران', 'تیم فروش']);

    const all = createSpaceTx(db, owner, { name: 'همه', kind: everyone.kind, memberUserIds: everyone.memberUserIds, originKey: everyone.key });
    archiveSpaceTx(db, owner, all.id);
    archiveSpaceTx(db, owner, made.id);
    // Closing a group was a decision; it is not offered again the next morning.
    expect(names(spaceSetup(db, owner).suggestions)).toEqual(['تیم فروش']);
  });

  it('keeps a key only when the business really has that suggestion', () => {
    const made = createSpaceTx(db, owner, { name: 'ساختگی', kind: 'team', originKey: 'job:hr' });
    expect((db.prepare('SELECT origin_key AS k FROM work_pods WHERE id = ?').get(made.id) as { k: string | null }).k).toBeNull();
    const real = createSpaceTx(db, owner, { name: 'فروش تهران', kind: 'team', originKey: 'job:salesperson' });
    expect((db.prepare('SELECT origin_key AS k FROM work_pods WHERE id = ?').get(real.id) as { k: string | null }).k).toBe('job:salesperson');
    // Renamed or not, the sales team is there now.
    expect(names(spaceSetup(db, owner).suggestions)).not.toContain('تیم فروش');
  });

  it('does not suggest a group for everyone in a business of two', () => {
    for (const id of ['u_sales2', 'u_buyer', 'u_keeper']) db.prepare('UPDATE user_policies SET active = 0 WHERE user_id = ?').run(id);
    expect(spaceSetup(db, owner).suggestions).toEqual([]);
  });
});
