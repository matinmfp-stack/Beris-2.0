// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FILE_CHUNK_BYTES, FILE_MAX_BYTES, type ConversationMessage, type MessageFile } from '../../types/conversations.ts';
import { GroupConversation } from '../spaces/GroupConversation.tsx';

/**
 * Files on the conversation screen: picked, sent in pieces with what has really arrived shown, tried
 * again after a broken connection, taken off before sending, and shown or handed over in a message.
 */
const DOT_BESIDE_DIGIT = /[·•]\s*[۰-۹0-9]|[۰-۹0-9٪]\s*[·•]/;
const CV = 'cv_sp1';
const PEOPLE = [{ userId: 'me', name: 'من' }, { userId: 'u2', name: 'سارا' }];

const message = (seq: number, over: Partial<ConversationMessage> = {}): ConversationMessage => ({
  id: `m${seq}`, seq, kind: 'text', authorUserId: 'u2', authorName: 'سارا', body: `پیام ${seq}`, removed: false, edited: false,
  replyToSeq: null, mentionUserIds: [], files: [], reactions: [], pinned: false, bookmarked: false,
  createdAtIso: '2026-12-22T08:00:00.000Z', mine: false, ...over,
});
const own = (seq: number, over: Partial<ConversationMessage> = {}) => message(seq, { authorUserId: 'me', authorName: 'من', mine: true, ...over });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const PICTURE: MessageFile = { id: 'f_pic', name: 'بار.png', size: 312_500, mime: 'image/png', kind: 'image', durationMs: null };
const PAPER: MessageFile = { id: 'f_pdf', name: 'پیش‌فاکتور.pdf', size: 2.44 * 1024 * 1024, mime: 'application/pdf', kind: 'file', durationMs: null };
const VOICE: MessageFile = { id: 'f_voice', name: 'voice.webm', size: 40_000, mime: 'audio/webm', kind: 'audio', durationMs: 7300 };

interface Upload { id: string; name: string; size: number; key: unknown; have: Set<number>; gone: boolean }
interface Call { method: string; url: string; body?: Record<string, unknown>; auth: string | null; bytes: number; signal: AbortSignal | null }

function serverWith(start: { messages?: ConversationMessage[]; mayPost?: boolean } = {}) {
  const messages = [...(start.messages ?? [])];
  const uploads: Upload[] = [];
  const calls: Call[] = [];
  const state = {
    /** Pieces wait here until `release()`; `drop` pieces are lost on the way; `noFile` is what a download answers instead. */
    hold: false as boolean | string,
    drop: 0,
    noFile: null as { status: number; error: string } | null,
    /** No room is left for this business's files. */
    full: false,
    /** The server is not taking messages just now. */
    noPost: false,
  };
  const waiting: Array<() => void> = [];
  const kindOf = (name: string): Pick<MessageFile, 'mime' | 'kind'> =>
    /\.(png|jpe?g)$/i.test(name) ? { mime: 'image/png', kind: 'image' } : /\.(webm|ogg)$/i.test(name) ? { mime: 'audio/webm', kind: 'audio' } : { mime: 'application/pdf', kind: 'file' };
  const ticket = (u: Upload) => ({ id: u.id, chunkBytes: FILE_CHUNK_BYTES, chunkCount: Math.ceil(u.size / FILE_CHUNK_BYTES), have: [...u.have].sort((a, b) => a - b), ready: false });

  const fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, url, body, auth: new Headers(init.headers).get('Authorization'), bytes: init.body instanceof Blob ? init.body.size : 0, signal: init.signal ?? null });
    const lastSeq = messages.reduce((n, m) => Math.max(n, m.seq), 0);

    if (method === 'GET' && url.startsWith(`/api/conversations/${CV}/messages`)) {
      return json({ conversationId: CV, messages, lastSeq, lastReadSeq: lastSeq, hasEarlier: false, mayPost: start.mayPost ?? true });
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/read`) return json({ lastReadSeq: lastSeq });
    if (method === 'POST' && url === `/api/conversations/${CV}/messages`) {
      if (state.noPost) {
        // A real server takes a moment to say no; the screen is drawn again in between.
        await new Promise((resolve) => setTimeout(resolve, 20));
        return json({ error: 'پیام فرستاده نشد. دوباره تلاش کنید.' }, 503);
      }
      const ids = (body?.fileIds as string[] | undefined) ?? [];
      const files = ids.map((id) => {
        const u = uploads.find((x) => x.id === id)!;
        return { id, name: u.name, size: u.size, durationMs: null, ...kindOf(u.name) };
      });
      const made = own(lastSeq + 1, { body: String(body?.body ?? ''), files });
      messages.push(made);
      return json({ message: made }, 201);
    }
    if (method === 'POST' && url === `/api/conversations/${CV}/files`) {
      const name = String(body?.name);
      if (name.endsWith('.exe')) return json({ error: 'این نوع فایل فرستاده نمی‌شود.' }, 415);
      if (state.full) return json({ error: 'جای فایل‌های این کسب‌وکار پر شده است.' }, 507);
      const begun = uploads.find((u) => u.key === body?.clientKey && !u.gone);
      if (begun) return json({ upload: ticket(begun) }, 201);
      const made: Upload = { id: `f${uploads.length + 1}`, name, size: Number(body?.size), key: body?.clientKey, have: new Set(), gone: false };
      uploads.push(made);
      return json({ upload: ticket(made) }, 201);
    }
    const piece = /^\/api\/conversations\/files\/([^/]+)\/chunks\/(\d+)$/.exec(url);
    if (method === 'PUT' && piece) {
      if (state.hold === true || state.hold === uploads.find((x) => x.id === piece[1])?.name) await new Promise<void>((resolve) => waiting.push(resolve));
      if ((init.signal as AbortSignal | undefined)?.aborted) throw new DOMException('aborted', 'AbortError');
      if (state.drop > 0) { state.drop--; throw new TypeError('Failed to fetch'); }
      const u = uploads.find((x) => x.id === piece[1] && !x.gone);
      if (!u) return json({ error: 'فایل پیدا نشد.' }, 404);
      if (u.name === 'fake.pdf') { u.gone = true; return json({ error: 'این فایل آن چیزی نیست که نامش می‌گوید و فرستاده نشد.' }, 415); }
      u.have.add(Number(piece[2]));
      return json({ upload: ticket(u) });
    }
    const done = /^\/api\/conversations\/files\/([^/]+)\/complete$/.exec(url);
    if (method === 'POST' && done) {
      const u = uploads.find((x) => x.id === done[1] && !x.gone);
      if (!u) return json({ error: 'فایل پیدا نشد.' }, 404);
      return json({ file: { id: u.id, name: u.name, size: u.size, durationMs: null, ...kindOf(u.name) } });
    }
    const one = /^\/api\/conversations\/files\/([^/]+)$/.exec(url);
    if (method === 'DELETE' && one) {
      const u = uploads.find((x) => x.id === one[1]);
      if (u) u.gone = true;
      return json({ ok: true });
    }
    if (method === 'GET' && one) {
      if (state.noFile) return json({ error: state.noFile.error }, state.noFile.status);
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    }
    const removed = /^\/api\/conversations\/messages\/([^/]+)$/.exec(url);
    if (method === 'DELETE' && removed) {
      const m = messages.find((x) => x.id === removed[1])!;
      Object.assign(m, { body: '', removed: true, files: [] });
      return json({ message: m });
    }
    return json({ error: 'راه ناشناس' }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const release = async () => {
    await act(async () => {
      waiting.splice(0).forEach((go) => go());
      await Promise.resolve();
    });
  };
  return {
    messages, uploads, calls, state, release,
    pieces: () => calls.filter((c) => c.method === 'PUT').map((c) => c.url.replace('/api/conversations/files/', '')),
    posted: () => calls.filter((c) => c.method === 'POST' && c.url === `/api/conversations/${CV}/messages`).map((c) => c.body),
    started: () => calls.filter((c) => c.method === 'POST' && c.url === `/api/conversations/${CV}/files`).map((c) => c.body),
    deleted: () => calls.filter((c) => c.method === 'DELETE').map((c) => c.url),
    downloads: () => calls.filter((c) => c.method === 'GET' && /^\/api\/conversations\/files\/[^/]+$/.test(c.url)),
  };
}

async function open(start: Parameters<typeof serverWith>[0] = {}) {
  const server = serverWith(start);
  const view = render(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t0" />);
  await waitFor(() => expect(screen.getByRole('log', { name: 'گفت‌وگوی گروه' }).getAttribute('aria-busy')).toBe('false'));
  return { ...server, ...view };
}
const fileOf = (name: string, size: number, type = ''): File => {
  const file = new File([new Uint8Array(Math.min(size, 16))], name, { type });
  Object.defineProperty(file, 'size', { value: size });
  // A slice of the stand-in is as long as the real one would be.
  Object.defineProperty(file, 'slice', { value: (from: number, to: number) => new Blob([new Uint8Array(Math.max(0, Math.min(to, size) - from))]) });
  return file;
};
const pick = (...files: File[]) => fireEvent.change(screen.getByLabelText('انتخاب فایل'), { target: { files } });
const tray = () => screen.getByRole('list', { name: 'فایل‌های این پیام' });
const sendButton = () => screen.getByRole('button', { name: 'فرستادن' }) as HTMLButtonElement;
const log = () => screen.getByRole('log', { name: 'گفت‌وگوی گروه' });

let urls = 0;
beforeEach(() => {
  urls = 0;
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: vi.fn(() => `blob:test/${++urls}`) });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (navigator as { mediaDevices?: unknown }).mediaDevices;
});

/** A microphone and a recorder that hand over some bytes when stopped. */
function microphone(how: { refuse?: string } = {}) {
  const stopTrack = vi.fn();
  const recorders: FakeRecorder[] = [];
  class FakeRecorder {
    static isTypeSupported = (mime: string) => mime.startsWith('audio/webm');
    state = 'inactive';
    mimeType: string;
    ondataavailable: ((e: { data: Blob }) => void) | null = null;
    onstop: (() => void) | null = null;
    constructor(_stream: unknown, options?: { mimeType?: string }) {
      this.mimeType = options?.mimeType ?? 'audio/webm';
      recorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      if (this.state === 'inactive') return;
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob([new Uint8Array(4000)]) });
      this.onstop?.();
    }
  }
  const asked = vi.fn(async () => {
    if (how.refuse) throw Object.assign(new Error('refused'), { name: how.refuse });
    return { getTracks: () => [{ stop: stopTrack }] };
  });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: asked } });
  return { asked, stopTrack, recorders };
}
const micButton = () => screen.queryByRole('button', { name: 'ضبط پیام صوتی' });
const recording = () => screen.findByRole('group', { name: 'ضبط پیام صوتی' });
const pause = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

describe('attaching files to a message', () => {
  it('is offered to somebody who may write, and not to a reader', async () => {
    await open();
    expect(screen.getByRole('button', { name: 'پیوست فایل' })).toBeTruthy();
    cleanup();
    await open({ mayPost: false });
    expect(screen.queryByRole('button', { name: 'پیوست فایل' })).toBeNull();
  });

  it('sends a picked file at once, shows how much has really arrived, and then lets it go with no text', async () => {
    const srv = await open();
    srv.state.hold = true;
    pick(fileOf('بار.png', FILE_CHUNK_BYTES * 2, 'image/png'));
    const item = await within(tray()).findByRole('listitem');
    expect(item.textContent).toContain('بار.png');
    const bar = within(item).getByRole('progressbar', { name: 'رسیدن بار.png' });
    expect(bar.getAttribute('aria-valuenow')).toBe('0');
    // Nothing goes while a file is still on its way, with words or without, by the button or by Enter.
    expect(sendButton().disabled).toBe(true);
    const words = screen.getByRole('textbox', { name: 'پیام شما' });
    fireEvent.change(words, { target: { value: 'در راه است' } });
    expect(sendButton().disabled).toBe(true);
    fireEvent.keyDown(words, { key: 'Enter' });
    fireEvent.change(words, { target: { value: '' } });

    await waitFor(() => expect(srv.pieces()).toEqual(['f1/chunks/0']));
    await srv.release();
    await waitFor(() => expect(within(tray()).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50'));
    expect(tray().textContent).toContain('۲۵۶ کیلوبایت از ۵۱۲ کیلوبایت');
    await waitFor(() => expect(srv.pieces()).toHaveLength(2));
    await srv.release();
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    expect(within(tray()).queryByRole('progressbar')).toBeNull();
    expect(tray().textContent).not.toMatch(DOT_BESIDE_DIGIT);

    expect(sendButton().disabled).toBe(false);
    fireEvent.click(sendButton());
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    expect(srv.posted()[0]).toMatchObject({ body: '', fileIds: ['f1'] });
    // The Enter pressed while it travelled sent nothing.
    expect(srv.posted()).toHaveLength(1);
    await waitFor(() => expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull());
    // It is in the conversation now, and was not thrown away on the server.
    expect(await within(log()).findByRole('button', { name: 'بزرگ دیدن بار.png' })).toBeTruthy();
    expect(srv.deleted()).toEqual([]);
  });

  it('sends several files in the order they were picked, with the text', async () => {
    const srv = await open();
    pick(fileOf('الف.png', 100), fileOf('ب.pdf', 200));
    await waitFor(() => expect(within(tray()).getAllByText('آماده')).toHaveLength(2));
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'دو فایل' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    expect(srv.posted()[0]).toMatchObject({ body: 'دو فایل', fileIds: ['f1', 'f2'] });
  });

  it('says the server\'s own words when it will not have a file, and offers no second try', async () => {
    await open();
    pick(fileOf('setup.exe', 100), fileOf('fake.pdf', 100));
    const alerts = await within(tray()).findAllByRole('alert');
    await waitFor(() => expect(within(tray()).getAllByRole('alert')).toHaveLength(2));
    expect(alerts[0].textContent).toBe('این نوع فایل فرستاده نمی‌شود.');
    expect(within(tray()).getAllByRole('alert')[1].textContent).toBe('این فایل آن چیزی نیست که نامش می‌گوید و فرستاده نشد.');
    expect(within(tray()).queryByRole('button', { name: /تلاش دوباره/ })).toBeNull();
    // A refused file holds the message back until it is taken off.
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'سلام' } });
    expect(sendButton().disabled).toBe(true);
    fireEvent.click(within(tray()).getByRole('button', { name: 'برداشتن setup.exe' }));
    fireEvent.click(within(tray()).getByRole('button', { name: 'برداشتن fake.pdf' }));
    expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull();
    expect(sendButton().disabled).toBe(false);
  });

  it('offers a second try after a broken connection, and goes on with the same file', async () => {
    const srv = await open();
    srv.state.drop = 3;
    pick(fileOf('بار.png', FILE_CHUNK_BYTES + 10));
    const again = await within(tray()).findByRole('button', { name: 'تلاش دوباره برای بار.png' }, { timeout: 8000 });
    expect(within(tray()).getByRole('alert').textContent).toContain('نرسید');
    fireEvent.click(again);
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    const keys = srv.started().map((b) => b?.clientKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(srv.uploads).toHaveLength(1);
  }, 12_000);

  it('takes a file off before sending, and tells the server to forget it', async () => {
    const srv = await open();
    pick(fileOf('بار.png', 100));
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    fireEvent.click(within(tray()).getByRole('button', { name: 'برداشتن بار.png' }));
    expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull();
    await waitFor(() => expect(srv.deleted()).toEqual(['/api/conversations/files/f1']));
    expect(sendButton().disabled).toBe(true);
  });

  it('calls off a file that is taken off while it travels', async () => {
    const srv = await open();
    srv.state.hold = true;
    pick(fileOf('بار.png', FILE_CHUNK_BYTES * 3));
    await waitFor(() => expect(srv.pieces()).toHaveLength(1));
    fireEvent.click(within(tray()).getByRole('button', { name: 'برداشتن بار.png' }));
    // The piece on its way is called off, not left to finish.
    expect(srv.calls.find((c) => c.method === 'PUT')?.signal?.aborted).toBe(true);
    await srv.release();
    await waitFor(() => expect(srv.deleted()).toEqual(['/api/conversations/files/f1']));
    expect(srv.pieces()).toHaveLength(1);
  });

  it('refuses on the spot a file that is too large or empty, and sends nothing of it', async () => {
    const srv = await open();
    pick(fileOf('فیلم بزرگ.mp4', FILE_MAX_BYTES + 1), fileOf('هیچ.txt', 0));
    const said = await screen.findByRole('alert');
    expect(said.textContent).toContain('فیلم بزرگ.mp4: این فایل از ۲۵ مگابایت بزرگ‌تر است.');
    expect(said.textContent).toContain('هیچ.txt: این فایل خالی است.');
    expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull();
    expect(srv.started()).toEqual([]);
  });

  it('takes ten files with one message and says so about the rest', async () => {
    const srv = await open();
    pick(...Array.from({ length: 12 }, (_, i) => fileOf(`p${i}.png`, 10)));
    await waitFor(() => expect(within(tray()).getAllByRole('listitem')).toHaveLength(10));
    expect((await screen.findByRole('alert')).textContent).toContain('با هر پیام تا ۱۰ فایل فرستاده می‌شود.');
    await waitFor(() => expect(srv.started()).toHaveLength(10));
  });

  it('takes a picture pasted into the box', async () => {
    const srv = await open();
    fireEvent.paste(screen.getByRole('textbox', { name: 'پیام شما' }), { clipboardData: { files: [fileOf('image.png', 50, 'image/png')] } });
    await waitFor(() => expect(tray().textContent).toContain('image.png'));
    await waitFor(() => expect(srv.started()).toHaveLength(1));
  });

  it('brings the box and its files into view when a file is picked', async () => {
    const into = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: into });
    try {
      await open();
      expect(into).not.toHaveBeenCalled();
      pick(fileOf('بار.png', 100));
      await waitFor(() => expect(tray().textContent).toContain('آماده'));
      expect(into).toHaveBeenCalledWith({ block: 'nearest' });
      expect((into.mock.instances[0] as unknown as HTMLElement).contains(tray())).toBe(true);
    } finally {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('is not offered while a sent message is being changed', async () => {
    await open({ messages: [own(1)] });
    fireEvent.click(within(log()).getByRole('button', { name: 'تغییر' }));
    expect(screen.queryByRole('button', { name: 'پیوست فایل' })).toBeNull();
  });

  it('forgets unsent files when the conversation is left', async () => {
    const srv = await open();
    pick(fileOf('بار.png', 100));
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    srv.unmount();
    await waitFor(() => expect(srv.deleted()).toEqual(['/api/conversations/files/f1']));
  });
});

describe('files in a message', () => {
  it('shows a picture, asked for with the sign-in, and opens it larger', async () => {
    const srv = await open({ messages: [message(1, { body: '', files: [PICTURE] })] });
    const thumb = await within(log()).findByRole('button', { name: 'بزرگ دیدن بار.png' });
    const img = await within(thumb).findByRole('img', { name: 'بار.png' });
    expect(img.getAttribute('src')).toBe('blob:test/1');
    expect(srv.downloads().map((c) => [c.url, c.auth])).toEqual([['/api/conversations/files/f_pic', 'Bearer tok']]);

    fireEvent.click(thumb);
    const dialog = screen.getByRole('dialog', { name: 'بار.png' });
    expect(within(dialog).getByRole('img', { name: 'بار.png' }).getAttribute('src')).toBe('blob:test/1');
    expect(within(dialog).getByRole('link', { name: 'دریافت' }).getAttribute('download')).toBe('بار.png');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    // Opened again, it is not asked for a second time.
    fireEvent.click(thumb);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'بستن' }));
    expect(srv.downloads()).toHaveLength(1);
    // Leaving the conversation lets go of what was fetched: nothing of it waits for the next person here.
    srv.unmount();
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test/1'));
  });

  it('keeps the keyboard inside the larger picture while it is open, and gives it back after', async () => {
    await open({ messages: [message(1, { body: '', files: [PICTURE] })] });
    const thumb = await within(log()).findByRole('button', { name: 'بزرگ دیدن بار.png' });
    await within(thumb).findByRole('img', { name: 'بار.png' });
    thumb.focus();
    fireEvent.click(thumb);
    const dialog = screen.getByRole('dialog', { name: 'بار.png' });
    const close = within(dialog).getByRole('button', { name: 'بستن' });
    const take = within(dialog).getByRole('link', { name: 'دریافت' });
    expect(document.activeElement).toBe(close);
    take.focus();
    fireEvent.keyDown(take, { key: 'Tab' });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(take);
    fireEvent.keyDown(take, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(thumb);
  });

  it('shows a paper by name and size, and hands it over when pressed', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const srv = await open({ messages: [message(1, { body: 'این را ببینید', files: [PAPER] })] });
    const paper = within(log()).getByRole('button', { name: 'دریافت پیش‌فاکتور.pdf' });
    expect(paper.textContent).toContain('پیش‌فاکتور.pdf');
    expect(paper.textContent).toContain('۲٫۴ مگابایت');
    expect(paper.textContent).not.toMatch(DOT_BESIDE_DIGIT);
    // Nothing is fetched until somebody wants it.
    expect(srv.downloads()).toEqual([]);
    fireEvent.click(paper);
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const link = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(link.download).toBe('پیش‌فاکتور.pdf');
    expect(link.href).toBe('blob:test/1');
    expect(srv.downloads().map((c) => c.auth)).toEqual(['Bearer tok']);
  });

  it('plays a recording when asked, and says how long it is', async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    const srv = await open({ messages: [message(1, { body: '', files: [VOICE] })] });
    const row = within(log()).getByRole('group', { name: 'صدا، ۰:۰۷' });
    expect(srv.downloads()).toEqual([]);
    fireEvent.click(within(row).getByRole('button', { name: 'پخش' }));
    await waitFor(() => expect(play).toHaveBeenCalledTimes(1));
    expect(srv.downloads()).toHaveLength(1);
    fireEvent.click(await within(row).findByRole('button', { name: 'ایست' }));
    expect(pause).toHaveBeenCalled();
  });

  it('says so beside the file when the server does not hand it over', async () => {
    const srv = serverWith({ messages: [message(1, { body: '', files: [PAPER] })] });
    srv.state.noFile = { status: 404, error: 'فایل پیدا نشد.' };
    render(<GroupConversation token="tok" conversationId={CV} myUserId="me" people={PEOPLE} talk="t0" />);
    fireEvent.click(await within(log()).findByRole('button', { name: 'دریافت پیش‌فاکتور.pdf' }));
    expect((await within(log()).findByRole('alert')).textContent).toBe('فایل پیدا نشد.');
  });

  it('shows nothing of the files of a message that was taken back', async () => {
    await open({ messages: [message(1, { body: '', removed: true, files: [] })] });
    expect(within(log()).queryByRole('button', { name: /دریافت|بزرگ دیدن/ })).toBeNull();
    expect(log().textContent).toContain('این پیام برداشته شد');
  });

  it('names what is answered when the answered message has only a file', async () => {
    await open({ messages: [message(1, { body: '', files: [PICTURE] }), own(2, { body: 'رسید', replyToSeq: 1 })] });
    const answer = log().querySelector('[data-seq="2"]') as HTMLElement;
    expect(answer.textContent).toContain('عکس');
  });
});

describe('a voice message', () => {
  it('is offered only where the browser can record, to somebody who may write a new message', async () => {
    await open();
    expect(micButton()).toBeNull();
    cleanup();
    microphone();
    await open();
    expect(micButton()).toBeTruthy();
    cleanup();
    await open({ mayPost: false });
    expect(micButton()).toBeNull();
    cleanup();
    await open({ messages: [own(1)] });
    fireEvent.click(within(log()).getByRole('button', { name: 'تغییر' }));
    expect(micButton()).toBeNull();
  });

  it('records with the time passing, and sends the recording with the words already written', async () => {
    const mic = microphone();
    const srv = await open();
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'گزارش امروز' } });
    fireEvent.click(micButton()!);
    const row = await recording();
    expect(mic.asked).toHaveBeenCalledWith({ audio: true });
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    expect(within(row).getByRole('timer').textContent).toBe('۰:۰۰');
    // The box for words is away while the microphone is open.
    expect(screen.queryByRole('textbox', { name: 'پیام شما' })).toBeNull();
    await pause(1150);
    expect(within(row).getByRole('timer').textContent).toBe('۰:۰۱');

    fireEvent.click(within(row).getByRole('button', { name: 'فرستادن پیام صوتی' }));
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    expect(srv.started()).toHaveLength(1);
    expect(srv.started()[0]).toMatchObject({ name: 'voice.webm', size: 4000, voice: true });
    const length = srv.started()[0]?.durationMs as number;
    expect(Number.isInteger(length) && length >= 1000 && length < 4000).toBe(true);
    expect(srv.posted()[0]).toMatchObject({ body: 'گزارش امروز', fileIds: ['f1'] });
    expect(mic.stopTrack).toHaveBeenCalled();
    // It is in the conversation, the box is back, and nothing waits in the row.
    expect(await within(log()).findByRole('group', { name: /^صدا/ })).toBeTruthy();
    expect((screen.getByRole('textbox', { name: 'پیام شما' }) as HTMLTextAreaElement).value).toBe('');
    expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull();
    await pause(50);
    expect(srv.posted()).toHaveLength(1);
  });

  it('throws the recording away when it is called off', async () => {
    const mic = microphone();
    const srv = await open();
    fireEvent.click(micButton()!);
    const row = await recording();
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    await pause(750);
    fireEvent.click(within(row).getByRole('button', { name: 'لغو ضبط' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'ضبط پیام صوتی' })).toBeNull());
    expect(mic.stopTrack).toHaveBeenCalled();
    await pause(50);
    expect(srv.started()).toEqual([]);
    expect(srv.posted()).toEqual([]);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'پیام شما' })).toBeTruthy();
  });

  it('keeps the keyboard with the recording, gives it back afterwards, and does not offer changing a message meanwhile', async () => {
    const mic = microphone();
    await open({ messages: [own(1)] });
    expect(within(log()).queryByRole('button', { name: 'تغییر' })).toBeTruthy();
    micButton()!.focus();
    fireEvent.click(micButton()!);
    const row = await recording();
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    expect(document.activeElement).toBe(row);
    expect(within(log()).queryByRole('button', { name: 'تغییر' })).toBeNull();
    // A reply can still be chosen: the recording then answers that message.
    expect(within(log()).queryByRole('button', { name: 'پاسخ' })).toBeTruthy();
    fireEvent.click(within(row).getByRole('button', { name: 'لغو ضبط' }));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'ضبط پیام صوتی' })).toBeNull());
    expect(document.activeElement).toBe(micButton());
    expect(within(log()).queryByRole('button', { name: 'تغییر' })).toBeTruthy();
  });

  it('says why when the microphone is not allowed', async () => {
    microphone({ refuse: 'NotAllowedError' });
    const srv = await open();
    fireEvent.click(micButton()!);
    expect((await screen.findByRole('alert')).textContent).toContain('دسترسی به میکروفون');
    expect(screen.queryByRole('group', { name: 'ضبط پیام صوتی' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'پیام شما' })).toBeTruthy();
    expect(srv.started()).toEqual([]);
  });

  it('does not send a recording too short to hold anything', async () => {
    const mic = microphone();
    const srv = await open();
    fireEvent.click(micButton()!);
    const row = await recording();
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    fireEvent.click(within(row).getByRole('button', { name: 'فرستادن پیام صوتی' }));
    expect((await screen.findByRole('alert')).textContent).toContain('صدایی ضبط نشد');
    expect(mic.stopTrack).toHaveBeenCalled();
    await pause(50);
    expect(srv.started()).toEqual([]);
    expect(srv.posted()).toEqual([]);
  });

  it('lets go of the microphone when the conversation is left while recording', async () => {
    const mic = microphone();
    const srv = await open();
    fireEvent.click(micButton()!);
    await recording();
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    await pause(750);
    srv.unmount();
    expect(mic.stopTrack).toHaveBeenCalled();
    await pause(50);
    expect(srv.started()).toEqual([]);
  });

  it('waits for the person after a recording did not arrive: a second try sends nothing by itself', async () => {
    microphone();
    const srv = await open();
    srv.state.drop = 3;
    fireEvent.click(micButton()!);
    const row = await recording();
    await pause(750);
    fireEvent.click(within(row).getByRole('button', { name: 'فرستادن پیام صوتی' }));
    const again = await within(tray()).findByRole('button', { name: 'تلاش دوباره برای پیام صوتی' }, { timeout: 8000 });
    expect(srv.posted()).toEqual([]);
    fireEvent.click(again);
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    await pause(100);
    expect(srv.posted()).toEqual([]);
    fireEvent.click(sendButton());
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    expect(srv.posted()[0]).toMatchObject({ fileIds: ['f1'] });
  }, 12_000);

  it('sends nothing by itself once a recording did not arrive, even when it is taken off while another file still travels', async () => {
    microphone();
    const srv = await open();
    srv.state.drop = 3;
    srv.state.hold = 'b.png';
    fireEvent.click(micButton()!);
    const row = await recording();
    await pause(750);
    fireEvent.click(within(row).getByRole('button', { name: 'فرستادن پیام صوتی' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeTruthy());
    pick(fileOf('b.png', 100));
    await within(tray()).findByRole('button', { name: 'تلاش دوباره برای پیام صوتی' }, { timeout: 8000 });
    fireEvent.click(within(tray()).getByRole('button', { name: 'برداشتن پیام صوتی' }));
    await srv.release();
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    await pause(100);
    expect(srv.posted()).toEqual([]);
  }, 12_000);

  it('tries the message once when the server does not take it, and keeps the recording for the person', async () => {
    microphone();
    const srv = await open();
    srv.state.noPost = true;
    fireEvent.click(micButton()!);
    const row = await recording();
    await pause(750);
    fireEvent.click(within(row).getByRole('button', { name: 'فرستادن پیام صوتی' }));
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    await pause(300);
    expect(srv.posted()).toHaveLength(1);
    expect(tray().textContent).toContain('پیام صوتی');
    // The person sends it again when the server is back.
    srv.state.noPost = false;
    fireEvent.click(sendButton());
    await waitFor(() => expect(srv.posted()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'فایل‌های این پیام' })).toBeNull());
    expect(srv.posted()[1]).toMatchObject({ fileIds: ['f1'] });
  });

  it('keeps a recording the server would not take in the row, and sends nothing by itself afterwards', async () => {
    microphone();
    const srv = await open();
    srv.state.full = true;
    fireEvent.click(micButton()!);
    const row = await recording();
    await pause(750);
    fireEvent.click(within(row).getByRole('button', { name: 'فرستادن پیام صوتی' }));
    expect((await within(tray()).findByRole('alert')).textContent).toBe('جای فایل‌های این کسب‌وکار پر شده است.');
    expect(tray().textContent).toContain('پیام صوتی');
    expect(srv.posted()).toEqual([]);
    // Taken off, the words go alone and once.
    fireEvent.click(within(tray()).getByRole('button', { name: 'برداشتن پیام صوتی' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'پیام شما' }), { target: { value: 'بعداً می‌گویم' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    await pause(50);
    expect(srv.posted()).toHaveLength(1);
    expect(srv.posted()[0]).toMatchObject({ body: 'بعداً می‌گویم' });
    expect(srv.posted()[0]?.fileIds).toBeUndefined();
  });

  it('ends by itself at ten minutes, keeps the recording in the row and leaves the sending to the person', async () => {
    const mic = microphone();
    const srv = await open();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    fireEvent.click(micButton()!);
    await recording();
    await waitFor(() => expect(mic.recorders).toHaveLength(1));
    // The page slept past the end: the recording still ends, and is never called longer than it may be.
    await act(async () => {
      vi.setSystemTime(Date.now() + 10 * 60 * 1000 + 5000);
      vi.advanceTimersByTime(300);
    });
    await waitFor(() => expect(tray().textContent).toContain('آماده'));
    expect(tray().textContent).toContain('۱۰:۰۰');
    expect(screen.getByText(/ضبط به ۱۰ دقیقه رسید/)).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'ضبط پیام صوتی' })).toBeNull();
    expect(mic.stopTrack).toHaveBeenCalled();
    expect(srv.started()[0]).toMatchObject({ voice: true, durationMs: 600_000 });
    await pause(50);
    expect(srv.posted()).toEqual([]);
    // The person sends it.
    fireEvent.click(sendButton());
    await waitFor(() => expect(srv.posted()).toHaveLength(1));
    expect(srv.posted()[0]).toMatchObject({ fileIds: ['f1'] });
  });
});
