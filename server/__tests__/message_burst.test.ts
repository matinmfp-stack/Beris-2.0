import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
}, 60_000);
afterAll(() => srv?.stop());

const send = (token: string) =>
  srv.call(token, 'POST', '/api/messages', { partyId: 'pty_mine', channel: 'sms', body: 'یادآوری سررسید' });

it('keeps every message of a burst, each with its own id', async () => {
  const token = await srv.login('u_owner');
  const results = await Promise.all(Array.from({ length: 300 }, () => send(token)));
  expect(results.filter((r) => r.status !== 200)).toEqual([]);
  expect(new Set(results.map((r) => r.body.id)).size).toBe(300);
}, 30_000);

it('answers with an error and stays up when saving a message fails', async () => {
  const token = await srv.login('u_owner');
  srv.db.exec("CREATE TRIGGER refuse_messages BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'disk trouble'); END");
  try {
    const failed = await send(token);
    expect(failed.status).toBe(500);
    expect(JSON.stringify(failed.body)).not.toContain('disk trouble');
  } finally {
    srv.db.exec('DROP TRIGGER refuse_messages');
  }
  expect((await srv.call(null, 'GET', '/api/health')).status).toBe(200);
});
