import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Space } from '../../src/types/spaces.ts';
import { NOW } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

/**
 * Work groups through the real server: every door asks who is calling, answers only about the caller's
 * own business, and stops the moment an account is turned off.
 */
let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_sales', role: 'sales' },
    { id: 'u_buyer', role: 'buyer' },
    { id: 'u_keeper', role: 'warehouse' },
  ]);
  srv.db.prepare("INSERT INTO businesses (id, name, trade_segment, owner_name, settings_json, demo_unlocked, created_at) VALUES ('biz_x', 'x', 'general', 'x', '{}', 0, ?)").run(NOW);
  srv.db.prepare("INSERT INTO users (id, business_id, name, phone_or_email, password_hash, role, created_at) VALUES ('u_x', 'biz_x', 'بیگانه', 'x@t', 'h', 'owner', ?)").run(NOW);
}, 60_000);
afterAll(() => srv?.stop());

beforeEach(() => {
  srv.db.exec("DELETE FROM work_space_members; DELETE FROM work_pods; DELETE FROM idempotency_records; UPDATE user_policies SET active = 1;");
});

const as = async (who: string, method: string, url: string, body?: unknown) => srv.call(await srv.login(who), method, url, body);
const make = async (who: string, body: Record<string, unknown> = {}): Promise<Space> => {
  const answer = await as(who, 'POST', '/api/spaces', { name: 'نمایشگاه پاییز', kind: 'project', memberUserIds: ['u_buyer'], ...body });
  expect(answer.status).toBe(201);
  return answer.body.space as Space;
};
const listed = async (who: string): Promise<Space[]> => (await as(who, 'GET', '/api/spaces')).body.spaces as Space[];

describe('/api/spaces', () => {
  it('answers nobody who has not signed in', async () => {
    for (const [method, url] of [
      ['GET', '/api/spaces'], ['GET', '/api/spaces/setup'], ['POST', '/api/spaces'], ['PATCH', '/api/spaces/x'], ['PUT', '/api/spaces/x/members/u_sales'],
      ['DELETE', '/api/spaces/x/members/u_sales'], ['POST', '/api/spaces/x/archive'], ['POST', '/api/spaces/x/restore'],
    ]) {
      expect((await srv.call(null, method, url, method === 'GET' ? undefined : {})).status, `${method} ${url}`).toBe(401);
    }
  });

  it('makes a group, shows it to its people only, and lets its manager change it', async () => {
    const space = await make('u_sales');
    expect(space).toMatchObject({ kind: 'project', my: { role: 'manager', mayManage: true } });
    expect((await listed('u_buyer')).map((s) => s.id)).toEqual([space.id]);
    expect(await listed('u_keeper')).toEqual([]);

    const added = await as('u_sales', 'PUT', `/api/spaces/${space.id}/members/u_keeper`, { role: 'follower' });
    expect(added.status).toBe(200);
    expect(added.body.space.members.map((m: { userId: string; role: string }) => [m.userId, m.role])).toEqual([
      ['u_sales', 'manager'], ['u_buyer', 'member'], ['u_keeper', 'follower'],
    ]);
    expect((await as('u_sales', 'PATCH', `/api/spaces/${space.id}`, { purpose: 'هماهنگی غرفه' })).body.space.purpose).toBe('هماهنگی غرفه');
    expect((await as('u_keeper', 'DELETE', `/api/spaces/${space.id}/members/u_keeper`)).status).toBe(200);
    expect(await listed('u_keeper')).toEqual([]);
    expect((await as('u_sales', 'POST', `/api/spaces/${space.id}/archive`)).body.space.archivedAtIso).not.toBeNull();
    expect((await as('u_sales', 'POST', `/api/spaces/${space.id}/restore`)).body.space.archivedAtIso).toBeNull();
  });

  it('refuses a member what is the manager’s, and an outsider everything', async () => {
    const space = await make('u_sales');
    expect((await as('u_buyer', 'PUT', `/api/spaces/${space.id}/members/u_keeper`, { role: 'member' })).status).toBe(403);
    expect((await as('u_buyer', 'POST', `/api/spaces/${space.id}/archive`)).status).toBe(403);
    expect((await as('u_keeper', 'PATCH', `/api/spaces/${space.id}`, { name: 'مال من' })).status).toBe(404);
    expect((await as('u_keeper', 'PUT', `/api/spaces/${space.id}/members/u_keeper`, { role: 'member' })).status).toBe(404);
    expect((await as('u_sales', 'POST', '/api/spaces', { name: 'تیم فروش', kind: 'team' })).status).toBe(403);
  });

  it('tells a person who can be put in a group and what they may make, within their own business', async () => {
    srv.db.prepare("INSERT OR IGNORE INTO warehouses (id, business_id, name, code, location, is_default, created_at) VALUES ('wh_x', 'biz_x', 'انبار بیگانه', 'X', '', 1, ?)").run(NOW);
    const seller = (await as('u_sales', 'GET', '/api/spaces/setup')).body;
    expect(seller.colleagues.map((c: { userId: string }) => c.userId).sort()).toEqual(['u_buyer', 'u_keeper', 'u_owner', 'u_sales']);
    expect(seller.kinds).toEqual(['project', 'temporary']);
    expect(seller.places).toEqual([]);
    expect(seller.suggestions).toEqual([]);

    const owner = (await as('u_owner', 'GET', '/api/spaces/setup')).body;
    expect(owner.kinds).toContain('warehouse');
    expect(owner.places.map((p: { id: string }) => p.id)).toEqual(['wh_a', 'wh_b']);
    const text = JSON.stringify([seller, owner]);
    for (const hidden of ['u_x', 'بیگانه', 'wh_x', '@t']) expect(text).not.toContain(hidden);

    // A suggestion is made like any other group, and is then no longer suggested.
    const everyone = owner.suggestions.find((s: { key: string }) => s.key === 'everyone');
    expect(everyone.memberUserIds.sort()).toEqual(['u_buyer', 'u_keeper', 'u_sales']);
    const made = await as('u_owner', 'POST', '/api/spaces', { name: everyone.name, kind: everyone.kind, memberUserIds: everyone.memberUserIds, originKey: everyone.key });
    expect(made.status).toBe(201);
    expect((await as('u_owner', 'GET', '/api/spaces/setup')).body.suggestions.map((s: { key: string }) => s.key)).not.toContain('everyone');
  });

  it('never reaches into another business', async () => {
    srv.db.prepare(
      `INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, auto_draft_for_target_role, pinned_notes_json, created_at, updated_at)
       VALUES ('sp_theirs', 'biz_x', 'گروه آن‌ها', '["u_x"]', '[]', 1, '[]', ?, ?)`
    ).run(NOW, NOW);
    srv.db.prepare("INSERT INTO work_space_members (space_id, business_id, user_id, role, added_at_iso) VALUES ('sp_theirs', 'biz_x', 'u_x', 'manager', ?)").run(NOW);

    expect((await listed('u_owner')).map((s) => s.id)).not.toContain('sp_theirs');
    for (const [method, url, body] of [
      ['PATCH', '/api/spaces/sp_theirs', { name: 'گرفتم' }],
      ['PUT', '/api/spaces/sp_theirs/members/u_owner', { role: 'manager' }],
      ['DELETE', '/api/spaces/sp_theirs/members/u_x', undefined],
      ['POST', '/api/spaces/sp_theirs/archive', {}],
    ] as const) {
      expect((await as('u_owner', method, url, body)).status, `${method} ${url}`).toBe(404);
    }
    // Nor can a person of that business be pulled into a group here.
    const space = await make('u_sales');
    expect((await as('u_sales', 'PUT', `/api/spaces/${space.id}/members/u_x`, { role: 'member' })).status).toBe(400);
    expect((await as('u_sales', 'POST', '/api/spaces', { name: 'با بیگانه', kind: 'project', memberUserIds: ['u_x'] })).status).toBe(400);
    expect(srv.db.prepare("SELECT name_fa, archived_at_iso FROM work_pods WHERE id = 'sp_theirs'").get()).toEqual({ name_fa: 'گروه آن‌ها', archived_at_iso: null });
  });

  it('stops answering a member the moment their account is turned off, even with the sign-in they already hold', async () => {
    const space = await make('u_sales');
    const token = await srv.login('u_buyer');
    expect((await srv.call(token, 'GET', '/api/spaces')).body.spaces).toHaveLength(1);
    srv.db.prepare("UPDATE user_policies SET active = 0 WHERE user_id = 'u_buyer'").run();
    const after = await srv.call(token, 'GET', '/api/spaces');
    expect(after.status).toBeGreaterThanOrEqual(401);
    expect(JSON.stringify(after.body)).not.toContain(space.id);
    expect((await srv.call(token, 'DELETE', `/api/spaces/${space.id}/members/u_buyer`)).status).toBeGreaterThanOrEqual(401);
  });

  it('makes one group when the same request arrives twice', async () => {
    const token = await srv.login('u_sales');
    const send = () =>
      fetch(`${srv.base}/api/spaces`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'Idempotency-Key': 'same-request-1' },
        body: JSON.stringify({ name: 'بار دوم', kind: 'project' }),
      }).then(async (r) => ({ status: r.status, body: (await r.json()) as { space: Space } }));
    const [first, second] = [await send(), await send()];
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body.space.id).toBe(first.body.space.id);
    expect(srv.db.prepare('SELECT COUNT(*) AS c FROM work_pods').get()).toEqual({ c: 1 });
  });

  it('gives the handoff board of a group to the people who may read it, and says when it is closed', async () => {
    type Pod = { id: string; closed?: boolean; memberUserIds: string[]; followerUserIds?: string[]; items: Array<{ titleFa: string }>; pinnedNotes: string[] };
    const board = async (who: string): Promise<Pod | undefined> =>
      ((await as(who, 'GET', '/api/workspace')).body.workPods as Pod[] | undefined)?.find((pod) => pod.id === space.id);
    const space = await make('u_sales');
    expect((await as('u_sales', 'PUT', `/api/spaces/${space.id}/members/u_keeper`, { role: 'follower' })).status).toBe(200);
    expect((await as('u_buyer', 'POST', `/api/os/pods/${space.id}/handoffs`, { kind: 'task', titleFa: 'چیدن میز نمایشگاه' })).status).toBe(201);
    expect((await as('u_buyer', 'POST', `/api/os/pods/${space.id}/notes`, { noteFa: 'کلید انبار پیش نگهبان است' })).status).toBe(200);

    // A follower reads what the members read, and is named as a follower, not as a member.
    const forKeeper = await board('u_keeper');
    expect(forKeeper).toMatchObject({ closed: false, memberUserIds: ['u_sales', 'u_buyer'], followerUserIds: ['u_keeper'], pinnedNotes: ['کلید انبار پیش نگهبان است'] });
    expect(forKeeper?.items.map((item) => item.titleFa)).toEqual(['چیدن میز نمایشگاه']);
    // ...but only reads: the doors that add to the board stay shut for a follower.
    expect((await as('u_keeper', 'POST', `/api/os/pods/${space.id}/handoffs`, { kind: 'task', titleFa: 'کار من' })).status).toBe(403);
    expect((await as('u_keeper', 'POST', `/api/os/pods/${space.id}/notes`, { noteFa: 'یادداشت من' })).status).toBe(403);

    // Taken out of the group, the follower no longer gets the board.
    expect((await as('u_sales', 'DELETE', `/api/spaces/${space.id}/members/u_keeper`)).status).toBe(200);
    expect(await board('u_keeper')).toBeUndefined();

    // Closing is told to everyone who still reads it.
    expect((await as('u_sales', 'POST', `/api/spaces/${space.id}/archive`)).status).toBe(200);
    expect(await board('u_buyer')).toMatchObject({ closed: true });
    expect((await as('u_sales', 'POST', `/api/spaces/${space.id}/restore`)).status).toBe(200);
    expect(await board('u_buyer')).toMatchObject({ closed: false });
  });

  it('checks the people of a group made by the older screen as well', async () => {
    expect((await as('u_sales', 'POST', '/api/os/pods', { nameFa: 'غرفه خرید', memberUserIds: ['u_sales', 'u_x'] })).status).toBe(400);
    const made = await as('u_sales', 'POST', '/api/os/pods', { nameFa: 'غرفه خرید', memberUserIds: ['u_sales', 'u_buyer'] });
    expect(made.status).toBe(201);
    expect((await listed('u_buyer')).map((s) => s.id)).toEqual([made.body.pod.id]);
  });
});
