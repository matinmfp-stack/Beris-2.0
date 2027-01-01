import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BareServer, startBareServer } from './helpers/liveServer.ts';

const ENV = { VITEST: undefined, BERIS_DEMO_FIXTURES: undefined };
const register = (srv: BareServer, token: string | null, name: string, phone: string, password = 'first-pass-1') =>
  srv.call(token, 'POST', '/api/auth/register-business', {
    businessName: name, ownerName: 'مالک', phoneOrEmail: phone, password,
  });
const login = (srv: BareServer, phoneOrEmail: string, password: string, businessId?: string) =>
  srv.call(null, 'POST', '/api/auth/login', { phoneOrEmail, password, businessId });
const list = async (srv: BareServer) => (await srv.call(null, 'GET', '/api/auth/businesses')).body;
const businessCount = (srv: BareServer) =>
  (srv.db.prepare('SELECT COUNT(*) AS c FROM businesses').get() as { c: number }).c;

describe('registering a business', () => {
  let srv: BareServer;
  let ownerToken: string;
  let firstId: string;
  beforeAll(async () => { srv = await startBareServer(ENV); }, 60_000);
  afterAll(() => srv?.stop());

  it('is open to anyone only while there is no business', async () => {
    expect(await list(srv)).toEqual({ businesses: [], hasBusinesses: false, registrationOpen: true });
    const first = await register(srv, null, 'فروشگاه یک', '09120000001');
    expect(first.status).toBe(200);
    ownerToken = first.body.token;
    firstId = first.body.user.businessId;

    const stranger = await register(srv, null, 'غریبه', '09120000009');
    expect(stranger.status).toBe(403);
    expect((await register(srv, 'not-a-token', 'غریبه', '09120000009')).status).toBe(403);
    expect(businessCount(srv)).toBe(1);
  });

  it('refuses a signed-in member who is not an owner', async () => {
    const added = await srv.call(ownerToken, 'POST', '/api/os/users', {
      name: 'حسابدار', phoneOrEmail: '09120000005', role: 'accountant', password: 'temp-pass-1',
    });
    expect(added.status).toBeLessThan(300);
    const member = await srv.call(null, 'POST', '/api/auth/login', {
      businessId: firstId, phoneOrEmail: '09120000005', password: 'temp-pass-1', newPassword: 'own-pass-1',
    });
    expect(member.status).toBe(200);
    expect((await register(srv, member.body.token, 'دیگری', '09120000005')).status).toBe(403);
  });

  it('names the business on the sign-in page while it is the only one', async () => {
    const body = await list(srv);
    expect(body).toMatchObject({ hasBusinesses: true, registrationOpen: false });
    expect(body.businesses.map((b: { name: string }) => b.name)).toEqual(['فروشگاه یک']);
  });

  it('lets a signed-in owner add another, and then names none of them to strangers', async () => {
    expect((await register(srv, ownerToken, 'فروشگاه دو', '09120000002', 'second-pass-1')).status).toBe(200);
    expect(await list(srv)).toEqual({ businesses: [], hasBusinesses: true, registrationOpen: false });
  });

  it('finds the business from the phone and password', async () => {
    const res = await login(srv, '09120000001', 'first-pass-1');
    expect(res.status).toBe(200);
    expect(res.body.user.businessId).toBe(firstId);
    expect((await login(srv, '09120000001', 'wrong-pass')).status).toBe(401);
    expect((await login(srv, '09129999999', 'first-pass-1')).status).toBe(401);
  });

  it('asks which business only after the password is right, and names only the matching ones', async () => {
    const third = await register(srv, ownerToken, 'فروشگاه سه', '09120000001', 'first-pass-1');
    const ask = await login(srv, '09120000001', 'first-pass-1');
    expect(ask.status).toBe(409);
    expect(ask.body.code).toBe('choose_business');
    expect(ask.body.token).toBeUndefined();
    expect(ask.body.businesses).toEqual([
      { id: firstId, name: 'فروشگاه یک' },
      { id: third.body.user.businessId, name: 'فروشگاه سه' },
    ]);
    expect(JSON.stringify((await login(srv, '09120000001', 'wrong-pass')).body)).not.toContain('فروشگاه');
    const chosen = await login(srv, '09120000001', 'first-pass-1', third.body.user.businessId);
    expect(chosen.body.user.businessId).toBe(third.body.user.businessId);
  });
});

it('BERIS_OPEN_REGISTRATION=1 keeps registration open for a hosted service', async () => {
  const srv = await startBareServer({ ...ENV, BERIS_OPEN_REGISTRATION: '1' });
  try {
    expect((await register(srv, null, 'یک', '09120000001')).status).toBe(200);
    expect((await register(srv, null, 'دو', '09120000002')).status).toBe(200);
    expect(await list(srv)).toEqual({ businesses: [], hasBusinesses: true, registrationOpen: true });
  } finally {
    await srv.stop();
  }
}, 60_000);
