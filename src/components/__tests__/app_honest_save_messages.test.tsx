// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

const messages: string[] = [];
vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: { onRunQuickAiPrompt: (text: string) => void; liveActivity?: { text: string } | null; children?: ReactNode }) => {
    const shown = props.liveActivity?.text;
    if (shown && messages.at(-1) !== shown) messages.push(shown);
    return (
      <div>
        <button type="button" onClick={() => props.onRunQuickAiPrompt('۲۵۰ هزار تومان کرایه بار')}>command</button>
        {props.children}
      </div>
    );
  },
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

const setOnline = (online: boolean) => {
  Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: online });
  fireEvent(window, new Event(online ? 'online' : 'offline'));
};

beforeEach(() => {
  localStorage.clear();
  messages.length = 0;
});
afterEach(() => {
  cleanup();
  setOnline(true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

/** Opens the expense form, filled in. `onPost` may throw to lose the answer; `breakRefresh` fails every later refresh. */
const openExpense = async (onPost: (attempt: number) => void = () => {}) => {
  const keys: string[] = [];
  const server = { breakRefresh: false };
  const snapshot = appSnapshot();
  stubAppServer(snapshot, (url, init) => {
    if (url === '/api/workspace' && server.breakRefresh) throw new TypeError('Failed to fetch');
    if (url === '/api/ai/command') {
      return {
        parsed: { action: 'create_expense_draft', expenseTitle: 'کرایه بار', expenseAmountRial: 2_500_000, paymentMode: 'bank', confidence: 0.9 },
        draftPreview: null,
      };
    }
    if (url === '/api/expenses' && init?.method === 'POST') {
      keys.push(String((init.headers as Record<string, string>)['Idempotency-Key']));
      onPost(keys.length);
      return { expense: { id: 'exp_1' } };
    }
    return undefined;
  });
  render(<App />);
  fireEvent.click(await screen.findByRole('button', { name: 'command' }, { timeout: 15000 }));
  const confirm = await screen.findByRole('button', { name: 'تأیید و ثبت هزینه' }, { timeout: 15000 });
  await waitFor(() => expect((screen.getByLabelText('مبلغ (تومان)') as HTMLInputElement).value).toBe('۲۵۰٬۰۰۰'));
  messages.length = 0;
  return { confirm, keys, server };
};

describe('what the app says after saving', () => {
  it('offline it says the document waits to be sent, and never that it is recorded', async () => {
    const { confirm, keys } = await openExpense();
    setOnline(false);
    fireEvent.click(confirm);
    await waitFor(() => expect(messages.some((m) => m.includes('آفلاین'))).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    expect(messages.at(-1)).toContain('آفلاین');
    expect(messages.join()).not.toContain('هزینه ثبت شد');
    expect(keys).toHaveLength(0);
  }, 40000);

  it('a full browser storage is an error, not a lost document', async () => {
    const { confirm } = await openExpense();
    setOnline(false);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    fireEvent.click(confirm);
    await screen.findByText(/حافظه مرورگر پر است/);
    expect(messages.join()).not.toMatch(/ذخیره شد|ثبت شد/);
  }, 40000);

  it('a saved document is not called a failure because the screen could not be refreshed', async () => {
    const { confirm, keys, server } = await openExpense();
    server.breakRefresh = true;
    fireEvent.click(confirm);
    await waitFor(() => expect(messages.at(-1)).toMatch(/ثبت شد.*تازه نشد/));
    expect(keys).toHaveLength(1);
    expect(screen.queryByText('Failed to fetch')).toBeNull();
  }, 40000);

  it('sending again after a lost answer uses the same key, so nothing is recorded twice', async () => {
    const { confirm, keys } = await openExpense((attempt) => {
      if (attempt === 1) throw new TypeError('Failed to fetch');
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(keys).toHaveLength(1));
    await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(confirm);
    await waitFor(() => expect(keys).toHaveLength(2));
    expect(keys[1]).toBe(keys[0]);
  }, 40000);

});
