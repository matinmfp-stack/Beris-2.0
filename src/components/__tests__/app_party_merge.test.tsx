// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', async () => ({ OsShellLayout: (await import('./appTestKit.tsx')).ShellStub }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));
vi.mock('../PartiesView.tsx', () => ({
  PartiesView: (props: { onMergeDuplicate?: (primary: string, duplicate: string) => Promise<void>; onPreviewMerge?: (a: string, b: string) => Promise<unknown> }) => (
    <>
      <span data-testid="may-join">{String(!!props.onPreviewMerge && !!props.onMergeDuplicate)}</span>
      <button type="button" onClick={() => void props.onPreviewMerge?.('p_keep', 'p_gone')}>preview</button>
      <button type="button" onClick={() => void props.onMergeDuplicate?.('p_keep', 'p_gone')}>merge</button>
    </>
  ),
}));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

const OWNER = { userId: 'usr_1', businessId: 'biz_1', active: true, isOwnerOrAdmin: true, effectiveRoleId: 'admin', activeRoles: ['admin'], permissions: [], scopes: {} };

describe('merging two records of the same party', () => {
  it('is handed to the owner and the accountant, whom the server accepts it from, and to nobody else', async () => {
    const mayJoin = async (authContext: unknown) => {
      stubAppServer(appSnapshot({ authContext }));
      render(<App />);
      fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/parties' }));
      const said = (await screen.findByTestId('may-join', undefined, { timeout: 10000 })).textContent;
      cleanup();
      return said;
    };
    expect(await mayJoin(OWNER)).toBe('true');
    expect(await mayJoin({ ...OWNER, isOwnerOrAdmin: false, effectiveRoleId: 'accountant', activeRoles: ['accountant'] })).toBe('true');
    expect(await mayJoin({ ...OWNER, isOwnerOrAdmin: false, effectiveRoleId: 'sales', activeRoles: ['sales'], permissions: ['sales.customer.manage'] })).toBe('false');
    expect(await mayJoin({ ...OWNER, isOwnerOrAdmin: false, effectiveRoleId: 'buyer', activeRoles: ['buyer'] })).toBe('false');
  }, 30000);

  it('sends the names the server reads, so the merge is not refused', async () => {
    const fetchMock = stubAppServer(appSnapshot({ authContext: OWNER }));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'go:business_space/parties' }));
    fireEvent.click(await screen.findByRole('button', { name: 'preview' }, { timeout: 10000 }));
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/parties/merge-preview?a=p_keep&b=p_gone')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'merge' }));
    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => url === '/api/parties/merge');
      expect(JSON.parse(String(call?.[1]?.body))).toEqual({ primaryPartyId: 'p_keep', duplicatePartyId: 'p_gone' });
    });
  }, 20000);
});
