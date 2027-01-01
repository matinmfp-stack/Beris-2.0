// @vitest-environment jsdom
import { useLayoutEffect, type ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { appSnapshot, stubAppServer } from './appTestKit.tsx';

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  // Opens the assistant at the first moment the screen is there, before anything scheduled for later has run.
  OsShellLayout: (props: { onOpenAiConversation: () => void; inlineConversationOpen?: boolean; children?: ReactNode }) => {
    const { onOpenAiConversation } = props;
    useLayoutEffect(() => {
      queueMicrotask(onOpenAiConversation);
      // Once, when the screen appears.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <p>{props.inlineConversationOpen ? 'assistant open' : 'assistant closed'}</p>;
  },
}));
vi.mock('../os/AiInlineConversationPanel.tsx', () => ({ AiInlineConversationPanel: () => null }));

import App from '../../App.tsx';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it('keeps the assistant open when it is opened right after signing in', async () => {
  localStorage.clear();
  stubAppServer(appSnapshot());
  render(<App />);
  await screen.findByText(/assistant (open|closed)/, undefined, { timeout: 15000 });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  expect(screen.getByText(/assistant (open|closed)/).textContent).toBe('assistant open');
}, 30000);
