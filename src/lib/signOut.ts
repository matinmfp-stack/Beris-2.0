import { clearWorkspaceCache, type OfflineScope } from './offline.ts';

/**
 * Ends the session on the server and removes the business data kept on this computer, then starts the app
 * over so nothing of this person stays in memory. Documents still waiting to be sent are kept for them.
 */
export async function signOut(input: { token: string; scope: OfflineScope; startOver: () => void }): Promise<void> {
  try {
    await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: `Bearer ${input.token}` } });
  } catch {
    // Unreachable server: the person still leaves this computer, and the session ends by itself later.
  }
  clearWorkspaceCache(input.scope);
  input.startOver();
}
