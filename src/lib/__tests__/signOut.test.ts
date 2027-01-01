// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { loadWorkspaceCache, saveWorkspaceCache } from '../offline.ts';
import { signOut } from '../signOut.ts';

const scope = { businessId: 'biz_1', userId: 'usr_1' };
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it.each([['the server answers', () => Promise.resolve(new Response('{}'))], ['the server cannot be reached', () => Promise.reject(new TypeError('Failed to fetch'))]])(
  'ends the session and leaves no business data on the computer when %s',
  async (_case, answer) => {
    const fetchMock = vi.fn(answer);
    vi.stubGlobal('fetch', fetchMock);
    saveWorkspaceCache(scope, { business: { id: 'biz_1' } });
    expect(loadWorkspaceCache(scope)).not.toBeNull();
    const startOver = vi.fn(() => expect(loadWorkspaceCache(scope)).toBeNull());
    await signOut({ token: 'tok', scope, startOver });
    expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', expect.objectContaining({ method: 'POST', headers: { Authorization: 'Bearer tok' } }));
    expect(startOver).toHaveBeenCalledTimes(1);
  }
);
