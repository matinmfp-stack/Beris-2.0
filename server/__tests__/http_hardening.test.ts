import { afterEach, expect, it } from 'vitest';
import { type BareServer, startBareServer } from './helpers/liveServer.ts';

let srv: BareServer | undefined;
afterEach(async () => { await srv?.stop(); srv = undefined; });

const register = { businessName: 'فروشگاه', ownerName: 'مالک', phoneOrEmail: '09120000001', password: 'first-pass-1' };
const sessionAddress = (s: BareServer) => (s.db.prepare('SELECT ip_address FROM user_sessions').get() as { ip_address: string }).ip_address;
const signUp = (s: BareServer, forwarded: string) =>
  fetch(`${s.base}/api/auth/register-business`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': forwarded },
    body: JSON.stringify(register),
  });

it('sends the headers that keep a browser from misusing the app', async () => {
  srv = await startBareServer();
  const api = (await fetch(`${srv.base}/api/health`)).headers;
  expect(api.get('x-content-type-options')).toBe('nosniff');
  expect(api.get('referrer-policy')).toBe('same-origin');
  expect(api.get('x-powered-by')).toBeNull();
  expect(api.get('cache-control')).toBe('no-store');
  const csp = api.get('content-security-policy') ?? '';
  for (const rule of ["script-src 'self'", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'self'"]) expect(csp).toContain(rule);
  expect(csp).not.toMatch(/script-src[^;]*unsafe/);
}, 60_000);

it('does not believe a forwarded address nobody vouches for', async () => {
  srv = await startBareServer();
  expect((await signUp(srv, '6.6.6.6')).status).toBe(200);
  expect(sessionAddress(srv)).toMatch(/127\.0\.0\.1$/);
}, 60_000);

it('behind a known proxy takes the address that proxy added, and may be shown inside AI Studio', async () => {
  srv = await startBareServer({ K_SERVICE: 'beris', HOST: '127.0.0.1' });
  expect((await signUp(srv, '6.6.6.6, 9.9.9.9')).status).toBe(200);
  expect(sessionAddress(srv)).toBe('9.9.9.9');
  expect((await fetch(`${srv.base}/api/health`)).headers.get('content-security-policy')).not.toContain('frame-ancestors');
}, 60_000);
