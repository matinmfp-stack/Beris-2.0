// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, jsonResponse, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
// The menu itself is tested on its own; here it only says what the app handed it.
vi.mock('../OsShellLayout.tsx', async () => {
  const { useTalk } = await import('../../contexts/TalkContext.tsx');
  return {
    OsShellLayout: (props: { talkBadgeCount?: number; talkGroupCount?: number; children?: ReactNode }) => {
      const session = useTalk();
      return (
        <div>
          <div data-testid="talk">{`${props.talkGroupCount} groups, ${props.talkBadgeCount} new`}</div>
          <div data-testid="session">
            {session ? `${session.myUserId} with ${session.token}: ${session.list.map((c) => c.id).join(', ')}` : 'nobody'}
          </div>
          <main>{props.children}</main>
        </div>
      );
    },
  };
});
vi.mock('../simple/SimpleExperience.tsx', () => ({ SimpleExperience: (props: { children?: ReactNode }) => props.children }));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('what is said in my groups, on every page', () => {
  it('hands the menu how many groups I read and how much is new in them', async () => {
    const fetchMock = stubAppServer(appSnapshot(), (url) =>
      url === '/api/conversations'
        ? { conversations: [{ spaceId: 'a', unread: 3, mentions: 1 }, { spaceId: 'b', unread: 2, mentions: 0 }] }
        : undefined
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('talk').textContent).toBe('2 groups, 5 new'));
    const asked = fetchMock.mock.calls.find(([url]) => url === '/api/conversations');
    expect((asked?.[1]?.headers as Record<string, string> | undefined)?.Authorization).toBe('Bearer tok');
  }, 20000);

  it('hands every page the list itself and who is signed in, for the «گفت‌وگو» button on a customer, an invoice, goods or a task', async () => {
    stubAppServer(appSnapshot(), (url) =>
      url === '/api/conversations'
        ? {
            conversations: [
              { id: 'rc_party_p1', kind: 'record', spaceId: null, unread: 2, mentions: 0 },
              { id: 'cv_a', kind: 'space', spaceId: 'a', unread: 0, mentions: 0 },
            ],
          }
        : undefined
    );
    render(<App />);
    await waitFor(() => expect(screen.getByTestId('session').textContent).toBe('usr_1 with tok: rc_party_p1, cv_a'));
  }, 20000);

  it('counts nothing when the list cannot be read', async () => {
    const fetchMock = stubAppServer(appSnapshot(), (url) => (url === '/api/conversations' ? jsonResponse({ error: 'نشد' }, 500) : undefined));
    render(<App />);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url === '/api/conversations')).toBe(true));
    expect(screen.getByTestId('talk').textContent).toBe('0 groups, 0 new');
  }, 20000);
});
