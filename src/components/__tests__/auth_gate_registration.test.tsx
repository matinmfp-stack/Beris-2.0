// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AuthGate } from '../AuthGate.tsx';

const CREATE = 'ساخت کسب‌وکار تازه';
const json = (body: unknown, status = 200) =>
  ({ ok: status < 300, status, headers: { get: () => 'application/json' }, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const signIn = () => fireEvent.click(screen.getByRole('button', { name: 'ورود' }));

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('offers a new business only while registration is open', () => {
  const business = [{ id: 'a', name: 'الف' }];
  const { rerender } = render(<AuthGate businesses={business} hasBusinesses registrationOpen={false} onSignedIn={async () => {}} />);
  expect(screen.queryByRole('button', { name: CREATE })).toBeNull();
  rerender(<AuthGate businesses={business} hasBusinesses registrationOpen onSignedIn={async () => {}} />);
  expect(screen.getByRole('button', { name: CREATE })).toBeTruthy();
});

it('signs in without a list of businesses, and asks which one when the server cannot tell', async () => {
  const sent: Array<Record<string, unknown>> = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    return body.businessId
      ? json({ token: 't', user: { id: 'u', businessId: body.businessId, name: 'م', role: 'owner' } })
      : json({ code: 'choose_business', error: 'کدام کسب‌وکار؟', businesses: [{ id: 'a', name: 'الف' }, { id: 'b', name: 'ب' }] }, 409);
  }));
  const onSignedIn = vi.fn(async () => {});
  render(<AuthGate businesses={[]} hasBusinesses registrationOpen={false} onSignedIn={onSignedIn} />);
  expect(screen.queryByLabelText('نام کسب‌وکار')).toBeNull();
  expect(screen.queryByLabelText('کسب‌وکار')).toBeNull();

  type('شماره موبایل یا ایمیل', '0912');
  type('رمز عبور', 'pass-1');
  signIn();
  fireEvent.change(await screen.findByLabelText('کسب‌وکار'), { target: { value: 'b' } });
  expect(onSignedIn).not.toHaveBeenCalled();
  signIn();
  await waitFor(() => expect(onSignedIn).toHaveBeenCalled());
  expect(sent[0].businessId).toBeUndefined();
  expect(sent[1]).toMatchObject({ businessId: 'b', phoneOrEmail: '0912', password: 'pass-1' });
});

it('opens the business named in the address even though it is not listed', async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => json({ token: 't', user: { id: 'u', businessId: 'z', name: 'م', role: 'owner' } }));
  vi.stubGlobal('fetch', fetchMock);
  render(<AuthGate businesses={[]} hasBusinesses registrationOpen={false} selectedId="z" onSignedIn={async () => {}} />);
  type('شماره موبایل یا ایمیل', '0912');
  type('رمز عبور', 'pass-1');
  signIn();
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).businessId).toBe('z');
});

it('forgets the offered businesses when another phone is typed', async () => {
  const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
    json({ code: 'choose_business', error: 'کدام؟', businesses: [{ id: 'a', name: 'الف' }, { id: 'b', name: 'ب' }] }, 409));
  vi.stubGlobal('fetch', fetchMock);
  render(<AuthGate businesses={[]} hasBusinesses registrationOpen={false} onSignedIn={async () => {}} />);
  type('شماره موبایل یا ایمیل', '0912');
  type('رمز عبور', 'pass-1');
  signIn();
  await screen.findByLabelText('کسب‌وکار');
  type('شماره موبایل یا ایمیل', '0935');
  expect(screen.queryByLabelText('کسب‌وکار')).toBeNull();
  signIn();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  expect(JSON.parse(String(fetchMock.mock.calls[1][1].body)).businessId).toBeUndefined();
});
