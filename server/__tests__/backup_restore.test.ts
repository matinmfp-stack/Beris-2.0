import { afterAll, beforeAll, expect, it } from 'vitest';
import { type BareServer, type LiveServer, startBareServer, startLiveServer } from './helpers/liveServer.ts';
import { BIZ } from './helpers/teamFixture.ts';

let source: LiveServer;
let target: BareServer;
beforeAll(async () => {
  [source, target] = await Promise.all([
    startLiveServer([{ id: 'u_owner', role: 'admin' }, { id: 'u_acc', role: 'accountant' }]),
    startBareServer(),
  ]);
}, 60_000);
afterAll(() => Promise.all([source?.stop(), target?.stop()]));

const download = async (token: string) => fetch(`${source.base}/api/backup/full`, { headers: { Authorization: `Bearer ${token}` } });
const restore = async (server: { base: string }, file: Uint8Array<ArrayBuffer>, password: string, token?: string) => {
  const form = new FormData();
  form.set('file', new Blob([file]), 'beris-backup.json.gz');
  form.set('password', password);
  const res = await fetch(`${server.base}/api/backup/restore`, { method: 'POST', body: form, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return { status: res.status, body: await res.json() };
};

it('carries a business to an empty installation, where only its owner gets in', async () => {
  const owner = await source.login('u_owner');
  const res = await download(owner);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-disposition')).toMatch(/beris-backup-.*\.json\.gz/);
  const file = new Uint8Array(await res.arrayBuffer());
  const old = (await source.call(owner, 'GET', '/api/workspace')).body;

  expect((await restore(target, new Uint8Array([1, 2, 3]), 'restored-1')).status).toBe(400);
  const back = await restore(target, file, 'restored-1');
  expect(back.status).toBe(200);
  expect(back.body.user).toMatchObject({ businessId: BIZ, role: 'owner' });
  const now = (await target.call(back.body.token, 'GET', '/api/workspace')).body;
  expect(now.products).toEqual(old.products);
  expect(now.journalEntries).toEqual(old.journalEntries);

  const login = (id: string, password: string) => target.call(null, 'POST', '/api/auth/login', { phoneOrEmail: `${id}@t`, password });
  expect((await login('u_owner', 'restored-1')).status).toBe(200);
  expect((await login('u_acc', 'team-pass-1')).status).toBe(401);

  // The installation is taken now: a stranger may not bring in anything, and the same business not twice.
  expect((await restore(target, file, 'restored-1')).status).toBe(403);
  expect((await restore(target, file, 'restored-1', back.body.token)).status).toBe(409);
});

it('gives the file to the owner only', async () => {
  expect((await download(await source.login('u_acc'))).status).toBe(403);
  expect((await source.call(null, 'GET', '/api/backup/full')).status).toBe(401);
});
