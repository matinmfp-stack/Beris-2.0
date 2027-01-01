import fs from 'node:fs';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { BIZ } from './helpers/teamFixture.ts';
import { type LiveServer, startLiveServer } from './helpers/liveServer.ts';

let srv: LiveServer;
beforeAll(async () => {
  srv = await startLiveServer([
    { id: 'u_owner', role: 'admin' },
    { id: 'u_acc', role: 'accountant' },
    { id: 'u_keeper', role: 'warehouse' },
    { id: 'u_sales', role: 'sales' },
  ]);
  srv.db.prepare("INSERT INTO work_pods (id, business_id, name_fa, member_user_ids_json, allowed_kinds_json, created_at, updated_at) VALUES ('pod_1', ?, 'غرفه', '[\"u_sales\"]', '[]', '', '')").run(BIZ);
}, 60_000);
afterAll(() => srv?.stop());

const post = async (id: string, path: string, body: unknown) => srv.call(await srv.login(id), 'POST', path, body);

it('the value of stock added without a purchase keeps to one limit, whichever form adds it', async () => {
  const product = (name: string, costPriceRial: number) => ({ name, stockQty: 30, costPriceRial, unitPriceRial: 2_000_000 });
  const batch = (lotNumber: string, qty: number) => ({ productId: 'prd_x', warehouseId: 'wh_a', lotNumber, expiryDateIso: '2030-01-01', qty, costPriceRial: 1_000_000 });
  expect((await post('u_keeper', '/api/products', product('کالای گران', 1_200_000))).status).toBe(403);
  expect((await post('u_keeper', '/api/inventory/batches', batch('L-1', 30))).status).toBe(403);
  expect(srv.db.prepare("SELECT COUNT(*) AS c FROM products WHERE name = 'کالای گران'").get()).toEqual({ c: 0 });
  expect(srv.db.prepare('SELECT COUNT(*) AS c FROM product_batches').get()).toEqual({ c: 0 });

  expect((await post('u_keeper', '/api/products', product('کالای ارزان', 100_000))).status).toBe(200);
  expect((await post('u_keeper', '/api/inventory/batches', batch('L-2', 5))).status).toBe(200);
  // Opening balances are the accountant's own work.
  expect((await post('u_acc', '/api/products', product('کالای حسابدار', 1_200_000))).status).toBe(200);
  expect((await post('u_owner', '/api/inventory/batches', batch('L-3', 30))).body).toMatchObject({ batch: { qtyOnHand: 30 } });
  expect((await post('u_owner', '/api/products', product('کالای مالک', 1_200_000))).status).toBe(200);
});

it('a handoff starts where every handoff starts, whatever the request says', async () => {
  const { status, body } = await post('u_sales', '/api/os/pods/pod_1/handoffs', { kind: 'task', titleFa: 'تحویل پالت', stage: 'posted' });
  expect([status, body.item?.stage]).toEqual([201, 'handed_off']);
});

it('the folder served to every visitor holds no working notes', () => {
  expect(fs.existsSync('public/assets/aistudio')).toBe(false);
});

it('STK-35: goods that are out of date, or whose expiry is not a date, are not received', async () => {
  const batch = (expiryDateIso: string) => ({ productId: 'prd_x', warehouseId: 'wh_a', lotNumber: 'L-9', expiryDateIso, qty: 1, costPriceRial: 1_000 });
  for (const day of ['2020-01-01', '1407/01/31', '2027-02-30']) {
    const { status, body } = await post('u_owner', '/api/inventory/batches', batch(day));
    expect([day, status]).toEqual([day, 400]);
    expect(body.error).toContain('انقضا');
  }
  expect(srv.db.prepare("SELECT COUNT(*) AS c FROM product_batches WHERE lot_number = 'L-9'").get()).toEqual({ c: 0 });
});
