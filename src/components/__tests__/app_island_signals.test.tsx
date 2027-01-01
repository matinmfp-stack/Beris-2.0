// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { appSnapshot, jsonResponse, nextSignIn, stubAppServer } from './appTestKit.tsx';
import type { IslandMessage } from '../island/islandSignals.ts';
import { SELF, type CapsuleEvent } from '../os/capsuleTypes.ts';

interface Shell {
  onSubmitCommand: (text: string) => void;
  onToggleVoice: () => void;
  onCancelVoice?: () => void;
  onCancelCommand?: () => void;
  onUndoInvoice?: (id: string) => void;
  onRunQuickAiPrompt: (text: string) => void;
  onSwitchBusiness: (id: string) => void;
  commandBusy: boolean;
  commandHeard?: string;
  isRecordingVoice: boolean;
  voiceLevels?: (() => readonly number[]) | null;
  liveActivity?: IslandMessage | null;
  capsuleEvent?: CapsuleEvent | null;
  assistantThread?: ReactNode;
  children?: ReactNode;
}
let shell: Shell;

vi.mock('../AuthGate.tsx', async () => ({ AuthGate: (await import('./appTestKit.tsx')).AuthGateStub }));
vi.mock('../OsShellLayout.tsx', () => ({
  OsShellLayout: (props: Shell) => {
    shell = props;
    return (
      <div data-testid="shell">
        {props.assistantThread}
        {props.children}
      </div>
    );
  },
}));
vi.mock('../TodayPulseView.tsx', () => ({ TodayPulseView: () => null }));

import App from '../../App.tsx';

const SLOW_START = { timeout: 15000 };
const ALL = ['system.permissions.manage', 'finance.journal.reverse'];
const start = async (answer: (url: string, init?: RequestInit) => unknown = () => undefined, permissions: string[] = ALL) => {
  const fetchMock = stubAppServer(appSnapshot({ authContext: { permissions }, invoices: [posted] }), answer);
  render(<App />);
  await screen.findByTestId('shell', undefined, SLOW_START);
  return fetchMock;
};

const posted = {
  id: 'inv_7', number: 'F-7', type: 'sale', docKind: 'invoice', status: 'confirmed', partyId: 'p_1', partyName: 'فروشگاه امید',
  issueDateIso: '2026-12-16', dueDateIso: '2026-12-16', createdAt: '2026-12-16T08:00:00.000Z', createdBy: 'usr_1', lines: [],
  taxableBaseRial: 10, taxTotalRial: 0, grandTotalRial: 10, paidTotalRial: 0, paidCashRial: 0, paidBankRial: 0, paidCheckRial: 0, remainingCreditRial: 10,
};
/** The island's «برگردان» only opens the document with the question; a reason and a second press do it. */
const takeBack = async () => {
  await act(async () => shell.onUndoInvoice?.('inv_7'));
  const go = await screen.findByRole('button', { name: 'بله، برگردانده شود' });
  fireEvent.change(screen.getByLabelText(/دلیل برگرداندن/), { target: { value: 'قیمت اشتباه بود' } });
  await act(async () => void fireEvent.click(go));
};

const first = { ...nextSignIn };
/** A colleague without any permission signs in on the same device. */
const switchPerson = async () => {
  Object.assign(nextSignIn, { token: 'tok_2', user: { id: 'usr_2', businessId: 'biz_1', name: 'همکار', role: 'sales' } });
  await act(async () => shell.onSwitchBusiness('biz_1'));
  await screen.findByTestId('shell');
};
const answerReply = (reply: string) => ({ parsed: { action: 'business_answer', reply } });

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  Object.assign(nextSignIn, first);
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('a recording', () => {
  const recorders: FakeRecorder[] = [];
  const stopTrack = vi.fn();
  class FakeRecorder {
    static isTypeSupported = () => true;
    mimeType = 'audio/webm';
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor() {
      recorders.push(this);
    }
    start() {}
    stop() {
      this.ondataavailable?.({ data: new Blob(['x'.repeat(500)]) });
      this.onstop?.();
    }
  }
  const listen = async () => {
    recorders.length = 0;
    stopTrack.mockClear();
    vi.stubGlobal('MediaRecorder', FakeRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }) },
    });
    const fetchMock = await start((url) => (url === '/api/ai/transcribe-command' ? { transcript: 'فروش امروز' } : undefined));
    await act(async () => shell.onToggleVoice());
    await waitFor(() => expect(shell.isRecordingVoice).toBe(true));
    const sent = () => fetchMock.mock.calls.filter(([url]) => url === '/api/ai/transcribe-command').length;
    return { sent };
  };

  it('is sent when it is finished', async () => {
    const { sent } = await listen();
    await act(async () => shell.onToggleVoice());
    await waitFor(() => expect(sent()).toBe(1));
  }, 30000);

  it('that is cancelled is not sent anywhere, and the microphone is let go', async () => {
    const { sent } = await listen();
    await act(async () => shell.onCancelVoice?.());
    expect(shell.isRecordingVoice).toBe(false);
    expect(stopTrack).toHaveBeenCalled();
    await act(async () => new Promise((done) => setTimeout(done, 50)));
    expect(sent()).toBe(0);
    expect(shell.liveActivity).toBeFalsy();
    // The next one is sent as usual.
    await act(async () => shell.onToggleVoice());
    await act(async () => shell.onToggleVoice());
    await waitFor(() => expect(sent()).toBe(1));
  }, 30000);

  it('ends when somebody else signs in, and is not sent', async () => {
    const { sent } = await listen();
    await switchPerson();
    expect(shell.isRecordingVoice).toBe(false);
    expect(stopTrack).toHaveBeenCalled();
    await act(async () => new Promise((done) => setTimeout(done, 50)));
    expect(sent()).toBe(0);
  }, 30000);
});

describe('the microphone', () => {
  it('pressed twice before it is allowed is opened once, and let go when the recording is thrown away', async () => {
    const tracks: Array<ReturnType<typeof vi.fn>> = [];
    const allow: Array<() => void> = [];
    class QuietRecorder {
      static isTypeSupported = () => true;
      mimeType = 'audio/webm';
      onstop: (() => void) | null = null;
      start() {}
      stop() {
        this.onstop?.();
      }
    }
    vi.stubGlobal('MediaRecorder', QuietRecorder);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: () =>
          new Promise((resolve) => {
            const stop = vi.fn();
            tracks.push(stop);
            allow.push(() => resolve({ getTracks: () => [{ stop }] }));
          }),
      },
    });
    await start();
    await act(async () => void shell.onToggleVoice());
    await act(async () => void shell.onToggleVoice());
    await act(async () => allow.forEach((yes) => yes()));
    expect(shell.isRecordingVoice).toBe(true);
    await act(async () => shell.onCancelVoice?.());
    expect(shell.isRecordingVoice).toBe(false);
    for (const stop of tracks) expect(stop).toHaveBeenCalled();
  }, 30000);
});

describe('when somebody else signs in on the same device', () => {
  it('the question of the first is over: its answer is shown to nobody', async () => {
    let answer: (body: unknown) => void = () => {};
    await start((url) => (url === '/api/ai/command' ? new Promise((resolve) => (answer = resolve)) : undefined));
    await act(async () => shell.onRunQuickAiPrompt('ماندهٔ مشتری نمونه؟'));
    expect(shell.commandBusy).toBe(true);
    await switchPerson();
    expect(shell.commandBusy).toBe(false);
    expect(shell.commandHeard).toBeFalsy();
    await act(async () => answer(answerReply('ماندهٔ محرمانه')));
    expect(screen.queryByText(/محرمانه/)).toBeNull();
  }, 30000);

  it('an answer that was already on screen is gone', async () => {
    await start((url) => (url === '/api/ai/command' ? answerReply('ماندهٔ محرمانه') : undefined));
    await act(async () => shell.onRunQuickAiPrompt('ماندهٔ مشتری نمونه؟'));
    expect(await screen.findByText(/محرمانه/)).toBeTruthy();
    await switchPerson();
    expect(screen.queryByText(/محرمانه/)).toBeNull();
  }, 30000);

  it('a photo that the first one sent is not reported to the second', async () => {
    let read: (body: unknown) => void = () => {};
    const queue = [{ id: 'rev_1', status: 'pending', kind: 'invoice_photo', invoiceType: 'purchase', title: 'خرید', fields: [], lines: [], createdAt: '2027-01-01T08:00:00.000Z' }];
    stubAppServer(appSnapshot({ authContext: { permissions: ALL }, reviewQueue: queue, invoices: [posted] }), (url) =>
      url === '/api/ai/ocr-invoice' ? new Promise((resolve) => (read = resolve)) : undefined
    );
    const { container } = render(<App />);
    await screen.findByTestId('shell', undefined, SLOW_START);
    const file = new File(['%PDF-1.4'], 'خرید.pdf', { type: 'application/pdf' });
    fireEvent.change(container.querySelector('input[type=file][accept*=pdf]')!, { target: { files: [file] } });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => url === '/api/ai/ocr-invoice')).toBe(true));
    await switchPerson();
    await act(async () => read({ reviewItem: { id: 'rev_1' } }));
    await act(async () => new Promise((done) => setTimeout(done, 30)));
    expect(shell.capsuleEvent).toBeFalsy();
  }, 30000);
});

describe('a question to the assistant', () => {
  it('that is asked while another one runs takes its place, so cancelling leaves nothing behind', async () => {
    const answers: Array<(body: unknown) => void> = [];
    await start((url) => (url === '/api/ai/command' ? new Promise((resolve) => answers.push(resolve)) : undefined));
    await act(async () => shell.onRunQuickAiPrompt('سود این ماه؟'));
    await act(async () => shell.onRunQuickAiPrompt('موجودی بانک؟'));
    await act(async () => shell.onCancelCommand?.());
    await act(async () => answers.forEach((answer) => answer(answerReply('پاسخ دیررسیده'))));
    expect(screen.queryByText(/دیررسیده/)).toBeNull();
    expect(shell.commandBusy).toBe(false);
  }, 30000);

  it('can be cancelled: its late answer is not shown and the next one may be asked', async () => {
    let answer: (body: unknown) => void = () => {};
    const asked: string[] = [];
    const fetchMock = await start();
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url !== '/api/ai/advisor') return jsonResponse({});
      asked.push(JSON.parse(String(init?.body)).question);
      return new Promise<Response>((resolve) => {
        answer = (body) => resolve(jsonResponse(body));
      });
    });
    await act(async () => shell.onSubmitCommand('سود این ماه چقدر است؟'));
    await waitFor(() => expect(asked).toHaveLength(1), SLOW_START);
    await waitFor(() => expect(shell.commandBusy).toBe(true));
    expect(shell.commandHeard).toBe('سود این ماه چقدر است؟');

    await act(async () => shell.onCancelCommand?.());
    expect(shell.commandBusy).toBe(false);
    await act(async () => answer({ conversationId: 'c1', answer: { providerName: 'x', reply: 'سود: یک عدد دیررسیده' } }));
    expect(screen.queryByText(/دیررسیده/)).toBeNull();
    expect(screen.getByText('درخواست لغو شد.')).toBeTruthy();

    await act(async () => shell.onSubmitCommand('موجودی بانک؟'));
    await waitFor(() => expect(asked).toHaveLength(2));
    await act(async () => answer({ conversationId: 'c1', answer: { providerName: 'x', reply: 'پاسخ دوم' } }));
    expect(await screen.findByText('پاسخ دوم')).toBeTruthy();
    expect(shell.commandBusy).toBe(false);
  }, 40000);
});

describe('a photographed invoice', () => {
  it('is told to the one who took it, until somebody has reviewed it', async () => {
    const queue = [{ id: 'rev_1', status: 'pending', kind: 'invoice_photo', invoiceType: 'purchase', title: 'خرید', fields: [], lines: [], createdAt: '2027-01-01T08:00:00.000Z' }];
    const snapshot = appSnapshot({ authContext: { permissions: ALL }, reviewQueue: queue, invoices: [posted] }) as Record<string, unknown>;
    stubAppServer(snapshot, (url) => (url === '/api/ai/ocr-invoice' ? { reviewItem: queue[0] } : undefined));
    const { container } = render(<App />);
    await screen.findByTestId('shell', undefined, SLOW_START);
    const file = new File(['%PDF-1.4'], 'خرید.pdf', { type: 'application/pdf' });
    fireEvent.change(container.querySelector('input[type=file][accept*=pdf]')!, { target: { files: [file] } });
    await waitFor(() => expect(shell.capsuleEvent?.actions[0]?.id).toBe('open_review'));
    expect(shell.capsuleEvent).toMatchObject({ permission: SELF, own: true, audience: { businessIds: ['biz_1'], userIds: ['usr_1'] } });
    // One thing is said once.
    expect(shell.liveActivity).toBeFalsy();

    snapshot.reviewQueue = [{ ...queue[0], status: 'approved' }];
    await takeBack();
    await waitFor(() => expect(shell.capsuleEvent).toBeFalsy());
  }, 30000);
});

describe('what the app says', () => {
  it('a refusal is red although its text has no such word', async () => {
    const fetchMock = await start();
    fetchMock.mockImplementation(async (url: string) =>
      url === '/api/invoices/inv_7/reverse' ? jsonResponse({ error: 'این سند در دورهٔ بسته است.' }, 409) : jsonResponse({})
    );
    await takeBack();
    await waitFor(() => expect(shell.liveActivity?.text).toBe('این سند در دورهٔ بسته است.'));
    expect(shell.liveActivity?.tone).toBe('error');
    expect(shell.liveActivity?.forUserId).toBe('usr_1');
  }, 30000);

  it('a reversal that was made is said as done', async () => {
    const fetchMock = await start((url) => (url === '/api/invoices/inv_7/reverse' ? { ok: true } : undefined));
    await act(async () => shell.onUndoInvoice?.('inv_7'));
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/reverse'))).toBe(false);
    await takeBack();
    await waitFor(() => expect(shell.liveActivity?.text).toContain('برگردان شد'));
    expect(shell.liveActivity?.tone).toBe('success');
  });

  it('offers a reversal only to someone whom the server lets reverse', async () => {
    await start(undefined, []);
    expect(shell.onUndoInvoice).toBeUndefined();
  }, 30000);

  it('an access rule waits for its approval only with someone who may approve it', async () => {
    const text = 'سقف تایید سارا را بگذار روی ۵۰ میلیون تومان';
    const users = [{ id: 'usr_1', businessId: 'biz_1', name: 'مالک', role: 'owner' }, { id: 'usr_2', businessId: 'biz_1', name: 'سارا', role: 'accountant' }];
    const userPolicies = [{ userId: 'usr_2', fullName: 'سارا', role: 'accountant', active: true }];
    stubAppServer(appSnapshot({ users, userPolicies, authContext: { permissions: ALL } }));
    render(<App />);
    await screen.findByTestId('shell', undefined, SLOW_START);
    await act(async () => shell.onSubmitCommand(text));
    expect(shell.capsuleEvent?.draft?.docKind).toBe('policy');
    expect(shell.capsuleEvent?.permission).toBe('system.permissions.manage');
    expect(shell.capsuleEvent?.audience).toMatchObject({ businessIds: ['biz_1'], userIds: ['usr_1'] });
    expect(shell.capsuleEvent?.permission).not.toBe(SELF);
    await switchPerson();
    expect(shell.capsuleEvent).toBeFalsy();
    Object.assign(nextSignIn, first);
    cleanup();

    stubAppServer(appSnapshot({ users, userPolicies, authContext: { permissions: [] } }), (url) =>
      url === '/api/ai/advisor' ? { conversationId: 'c1', answer: { providerName: 'x', reply: 'این کار با مدیر است.' } } : undefined
    );
    render(<App />);
    await screen.findByTestId('shell', undefined, SLOW_START);
    await act(async () => shell.onSubmitCommand(text));
    expect(await screen.findByText('این کار با مدیر است.')).toBeTruthy();
    expect(shell.capsuleEvent).toBeFalsy();
  }, 40000);
});
