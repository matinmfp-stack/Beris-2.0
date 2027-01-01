import { afterAll, beforeAll, expect, it } from 'vitest';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
let owner: string;
beforeAll(async () => {
  srv = await startLiveServer([{ id: 'u_owner', role: 'admin' }]);
  owner = await srv.login('u_owner');
}, 60_000);
afterAll(() => srv?.stop());

const save = async (body: Record<string, unknown>) => {
  const res = await srv.call(owner, 'POST', '/api/settings', body);
  expect(res.status).toBe(200);
  return (await srv.call(owner, 'GET', '/api/workspace')).body.business.settings as { uiMode?: string; currencyDisplay?: string };
};

it('SHL-06: saving one setting does not choose a view for the business', async () => {
  // A business that never chose: its people see what suits their number, until somebody chooses.
  const row = srv.db.prepare('SELECT id, settings_json FROM businesses LIMIT 1').get() as { id: string; settings_json: string };
  const { uiMode: _chosen, ...settings } = JSON.parse(row.settings_json) as Record<string, unknown>;
  srv.db.prepare('UPDATE businesses SET settings_json = ? WHERE id = ?').run(JSON.stringify(settings), row.id);
  const after = await save({ currencyDisplay: 'rial' });
  expect(after.currencyDisplay).toBe('rial');
  expect(after.uiMode).toBeUndefined();
  expect((await save({ uiMode: 'simple' })).uiMode).toBe('simple');
  expect((await save({ currencyDisplay: 'toman' })).uiMode).toBe('simple');
});
