import { afterEach, describe, expect, it, vi } from 'vitest';
import { FILE_CHUNK_BYTES, FILE_MAX_BYTES, type MessageFile, type UploadTicket } from '../../types/conversations.ts';
import { discardUpload, fetchFileBlob, FileUrls, uploadFile, UploadError } from '../fileUpload.ts';
import { durationWords, fileSizeWords, fileWords, refusedBeforeSending, voiceFileName } from '../messageFiles.ts';
import { describeMicrophoneProblem } from '../voiceInput.ts';

/**
 * Sending a file from the screen: in pieces, telling how much of it the server really holds, going on
 * from where it stopped, and saying plainly when the server will not have it.
 */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const FILE: MessageFile = { id: 'f1', name: 'بار.png', size: 0, mime: 'image/png', kind: 'image', durationMs: null };

interface Seen { method: string; url: string; auth: string | null; type: string | null; size: number; body: unknown }
/** A server that holds pieces. `fail` decides what to answer instead, for one request. */
function server(size: number, fail: (seen: Seen, nth: number) => Response | 'drop' | null = () => null) {
  const chunkCount = Math.ceil(size / FILE_CHUNK_BYTES);
  const have = new Set<number>();
  const seen: Seen[] = [];
  let starts = 0;
  const ticket = (): UploadTicket => ({ id: 'f1', chunkBytes: FILE_CHUNK_BYTES, chunkCount, have: [...have].sort((a, b) => a - b), ready: false });
  const fetchStub = vi.fn(async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    const body = init.body;
    const one: Seen = {
      method: init.method ?? 'GET', url, auth: headers.get('Authorization'), type: headers.get('Content-Type'),
      size: body instanceof Blob ? body.size : 0, body: typeof body === 'string' ? JSON.parse(body) : null,
    };
    seen.push(one);
    if ((init.signal as AbortSignal | undefined)?.aborted) throw new DOMException('aborted', 'AbortError');
    const instead = fail(one, seen.length);
    if (instead === 'drop') throw new TypeError('Failed to fetch');
    if (instead) return instead;
    if (one.method === 'POST' && url === '/api/conversations/cv_1/files') { starts++; return json({ upload: ticket() }, 201); }
    const piece = /^\/api\/conversations\/files\/f1\/chunks\/(\d+)$/.exec(url);
    if (one.method === 'PUT' && piece) { have.add(Number(piece[1])); return json({ upload: ticket() }); }
    if (one.method === 'POST' && url === '/api/conversations/files/f1/complete') return json({ file: { ...FILE, size } });
    if (one.method === 'DELETE' && url === '/api/conversations/files/f1') return json({ ok: true });
    return json({ error: 'راه ناشناس' }, 404);
  });
  vi.stubGlobal('fetch', fetchStub);
  return { seen, have, starts: () => starts, pieces: () => seen.filter((s) => s.method === 'PUT').map((s) => Number(s.url.split('/').pop())) };
}
const blob = (size: number) => new Blob([new Uint8Array(size)]);
const send = (size: number, more: Partial<Parameters<typeof uploadFile>[0]> = {}) =>
  uploadFile({ token: 'tok', conversationId: 'cv_1', file: blob(size), name: 'بار.png', clientKey: 'k1', wait: async () => {}, ...more });

afterEach(() => vi.unstubAllGlobals());

describe('sending a file', () => {
  it('goes in pieces, in order, each as bytes with the sign-in, and tells how much has really arrived', async () => {
    const size = FILE_CHUNK_BYTES * 2 + 100;
    const srv = server(size);
    const progress: number[] = [];
    const file = await send(size, { onProgress: (sent) => progress.push(sent) });
    expect(file).toEqual({ ...FILE, size });
    expect(srv.seen[0]).toMatchObject({ method: 'POST', auth: 'Bearer tok', body: { name: 'بار.png', size, clientKey: 'k1' } });
    expect(srv.pieces()).toEqual([0, 1, 2]);
    expect(srv.seen.filter((s) => s.method === 'PUT').map((s) => [s.size, s.type, s.auth])).toEqual([
      [FILE_CHUNK_BYTES, 'application/octet-stream', 'Bearer tok'],
      [FILE_CHUNK_BYTES, 'application/octet-stream', 'Bearer tok'],
      [100, 'application/octet-stream', 'Bearer tok'],
    ]);
    // Nothing is claimed before the server has it, and all of it once it does.
    expect(progress).toEqual([0, FILE_CHUNK_BYTES, FILE_CHUNK_BYTES * 2, size]);
    expect(srv.seen.at(-1)?.url).toBe('/api/conversations/files/f1/complete');
  });

  it('tells which file it is as soon as the server has named it, so it can be called off there too', async () => {
    const srv = server(FILE_CHUNK_BYTES * 2);
    const begun: Array<[string, number]> = [];
    await send(FILE_CHUNK_BYTES * 2, { onBegun: (id) => begun.push([id, srv.pieces().length]) });
    expect(begun).toEqual([['f1', 0]]);
  });

  it('says a recording is one, with how long it is', async () => {
    const srv = server(500);
    await send(500, { name: 'voice.webm', voice: true, durationMs: 7300 });
    expect(srv.seen[0].body).toEqual({ name: 'voice.webm', size: 500, voice: true, durationMs: 7300, clientKey: 'k1' });
  });

  it('tries a piece again when the connection drops, without sending the others twice', async () => {
    const size = FILE_CHUNK_BYTES * 3;
    let dropped = 0;
    const srv = server(size, (seen) => (seen.url.endsWith('/chunks/1') && dropped++ < 2 ? 'drop' : null));
    const waits: number[] = [];
    await send(size, { wait: async (ms) => { waits.push(ms); } });
    expect(srv.pieces()).toEqual([0, 1, 1, 1, 2]);
    expect(waits).toHaveLength(2);
  });

  it('gives up after a few tries, and the next try goes on from the pieces that arrived', async () => {
    const size = FILE_CHUNK_BYTES * 3;
    let down = true;
    const srv = server(size, (seen) => (down && seen.url.endsWith('/chunks/1') ? 'drop' : null));
    const progress: number[] = [];
    const failed = await send(size, { onProgress: (sent) => progress.push(sent) }).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(UploadError);
    expect((failed as UploadError).again).toBe(true);
    expect(srv.pieces()).toEqual([0, 1, 1, 1]);

    down = false;
    progress.length = 0;
    await send(size, { onProgress: (sent) => progress.push(sent) });
    // The same key: the server answers with the same file and what it holds of it.
    expect(srv.starts()).toBe(2);
    expect(srv.seen.filter((s) => s.method === 'POST' && s.url.endsWith('/files')).map((s) => (s.body as { clientKey: string }).clientKey)).toEqual(['k1', 'k1']);
    expect(srv.pieces().slice(4)).toEqual([1, 2]);
    expect(progress).toEqual([FILE_CHUNK_BYTES, FILE_CHUNK_BYTES * 2, size]);
  });

  it('stops at once when the server will not have the file, with the server\'s own words', async () => {
    const srv = server(500, (seen) => (seen.method === 'PUT' ? json({ error: 'این فایل آن چیزی نیست که نامش می‌گوید و فرستاده نشد.' }, 415) : null));
    const failed = await send(500).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(UploadError);
    expect((failed as UploadError).message).toBe('این فایل آن چیزی نیست که نامش می‌گوید و فرستاده نشد.');
    expect((failed as UploadError).again).toBe(false);
    expect(srv.pieces()).toEqual([0]);
  });

  it('knows which refusals may pass later and which will not', async () => {
    const after = async (status: number) => {
      server(500, (seen) => (seen.method === 'POST' && seen.url.endsWith('/files') ? json({ error: 'نشد' }, status) : null));
      return ((await send(500).catch((err: unknown) => err)) as UploadError).again;
    };
    expect(await after(415)).toBe(false);
    expect(await after(413)).toBe(false);
    expect(await after(403)).toBe(false);
    expect(await after(507)).toBe(false);
    expect(await after(429)).toBe(true);
    expect(await after(500)).toBe(true);
    expect(await after(503)).toBe(true);
  });

  it('sends nothing more once it is called off', async () => {
    const size = FILE_CHUNK_BYTES * 3;
    const controller = new AbortController();
    const srv = server(size, (seen) => { if (seen.url.endsWith('/chunks/0')) controller.abort(); return null; });
    const failed = await send(size, { signal: controller.signal }).catch((err: unknown) => err);
    expect((failed as Error).name).toBe('AbortError');
    expect(srv.pieces()).toEqual([0]);
  });

  it('asks only for the end when the server already holds every piece', async () => {
    const srv = server(FILE_CHUNK_BYTES * 2);
    srv.have.add(0); srv.have.add(1);
    const progress: number[] = [];
    await send(FILE_CHUNK_BYTES * 2, { onProgress: (sent) => progress.push(sent) });
    expect(srv.pieces()).toEqual([]);
    expect(progress).toEqual([FILE_CHUNK_BYTES * 2]);
  });
});

describe('a file that is not wanted any more', () => {
  it('is thrown away on the server, and a failure of that is nobody\'s trouble', async () => {
    const srv = server(10);
    await discardUpload('tok', 'f1');
    expect(srv.seen[0]).toMatchObject({ method: 'DELETE', url: '/api/conversations/files/f1', auth: 'Bearer tok' });
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await expect(discardUpload('tok', 'f1')).resolves.toBeUndefined();
  });
});

describe('taking a file', () => {
  it('asks with the sign-in and hands the bytes', async () => {
    const fetchStub = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'Content-Type': 'image/png' } }));
    vi.stubGlobal('fetch', fetchStub);
    const got = await fetchFileBlob({ token: 'tok', fileId: 'f 1' });
    expect(got.size).toBe(3);
    expect(fetchStub.mock.calls[0][0]).toBe('/api/conversations/files/f%201');
    expect(new Headers(fetchStub.mock.calls[0][1]?.headers).get('Authorization')).toBe('Bearer tok');
  });

  it('says what the server said when it is not handed over', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'فایل پیدا نشد.' }, 404)));
    await expect(fetchFileBlob({ token: 'tok', fileId: 'f1' })).rejects.toThrow('فایل پیدا نشد.');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>', { status: 502 })));
    await expect(fetchFileBlob({ token: 'tok', fileId: 'f1' })).rejects.toThrow('فایل دریافت نشد. دوباره تلاش کنید.');
  });
});

describe('pictures and recordings of an open conversation', () => {
  it('asks for each once, again after a refusal, and lets go of all of them when the conversation is left', async () => {
    let made = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:test/${++made}`);
    const letGo = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
    let refuse = true;
    const fetchStub = vi.fn(async (url: string) => (url.endsWith('/f2') && refuse ? json({ error: 'فایل پیدا نشد.' }, 404) : new Response(new Uint8Array([1]))));
    vi.stubGlobal('fetch', fetchStub);

    const urls = new FileUrls('tok');
    expect(await Promise.all([urls.get('f1'), urls.get('f1')])).toEqual(['blob:test/1', 'blob:test/1']);
    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(new Headers((fetchStub.mock.calls[0] as unknown as [string, RequestInit])[1].headers).get('Authorization')).toBe('Bearer tok');

    await expect(urls.get('f2')).rejects.toThrow('فایل پیدا نشد.');
    refuse = false;
    expect(await urls.get('f2')).toBe('blob:test/2');
    expect(fetchStub).toHaveBeenCalledTimes(3);

    urls.drop();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(letGo.mock.calls.map((call) => call[0]).sort()).toEqual(['blob:test/1', 'blob:test/2']);
    // What was let go is fetched anew when somebody wants it again.
    expect(await urls.get('f1')).toBe('blob:test/3');
    expect(fetchStub).toHaveBeenCalledTimes(4);
  });
});

describe('why a recording did not begin', () => {
  const named = (name: string, message = 'Not supported') => Object.assign(new Error(message), { name });

  it('says what to do about a microphone that is not allowed, missing or busy', () => {
    expect(describeMicrophoneProblem(named('NotAllowedError'))).toContain('دسترسی به میکروفون');
    expect(describeMicrophoneProblem(named('SecurityError'))).toContain('دسترسی به میکروفون');
    expect(describeMicrophoneProblem(named('NotFoundError'))).toContain('میکروفونی');
    expect(describeMicrophoneProblem(named('NotReadableError'))).toContain('برنامهٔ دیگری');
  });

  it('never repeats the words of the browser', () => {
    for (const err of [named('NotSupportedError'), named('TypeError', 'undefined is not a function'), new Error('Not supported'), 'x', null]) {
      const said = describeMicrophoneProblem(err);
      expect(said).toMatch(/[\u0600-\u06FF]/);
      expect(said).not.toMatch(/[A-Za-z]/);
    }
  });
});

describe('words about a file', () => {
  it('names a recording by what the recorder made, so the server reads it as a recording', () => {
    expect(voiceFileName('audio/webm;codecs=opus')).toBe('voice.webm');
    expect(voiceFileName('audio/mp4')).toBe('voice.m4a');
    expect(voiceFileName('audio/ogg;codecs=opus')).toBe('voice.ogg');
    expect(voiceFileName('')).toBe('voice.webm');
  });

  it('says its size the way a person does', () => {
    expect(fileSizeWords(0)).toBe('۰ بایت');
    expect(fileSizeWords(900)).toBe('۹۰۰ بایت');
    expect(fileSizeWords(1024)).toBe('۱ کیلوبایت');
    expect(fileSizeWords(312_500)).toBe('۳۰۵ کیلوبایت');
    expect(fileSizeWords(1024 * 1024)).toBe('۱ مگابایت');
    expect(fileSizeWords(2.44 * 1024 * 1024)).toBe('۲٫۴ مگابایت');
    expect(fileSizeWords(FILE_MAX_BYTES)).toBe('۲۵ مگابایت');
  });

  it('says how long a recording is', () => {
    expect(durationWords(0)).toBe('۰:۰۰');
    expect(durationWords(7300)).toBe('۰:۰۷');
    expect(durationWords(83_000)).toBe('۱:۲۳');
    expect(durationWords(3_600_000)).toBe('۶۰:۰۰');
    expect(durationWords(null)).toBe('');
  });

  it('names what a message carries when it has no text', () => {
    const f = (kind: MessageFile['kind'], name = 'a') => ({ ...FILE, kind, name });
    expect(fileWords([])).toBe('');
    expect(fileWords([f('image')])).toBe('عکس');
    expect(fileWords([f('audio')])).toBe('صدا');
    expect(fileWords([f('video')])).toBe('فیلم');
    expect(fileWords([f('file', 'پیش‌فاکتور.pdf')])).toBe('پیش‌فاکتور.pdf');
    expect(fileWords([f('image'), f('image'), f('file')])).toBe('۳ فایل');
  });

  it('refuses on the spot what the server would refuse for its size', () => {
    expect(refusedBeforeSending({ size: 0 })).toBe('این فایل خالی است.');
    expect(refusedBeforeSending({ size: FILE_MAX_BYTES + 1 })).toBe('این فایل از ۲۵ مگابایت بزرگ‌تر است.');
    expect(refusedBeforeSending({ size: FILE_MAX_BYTES })).toBeNull();
    expect(refusedBeforeSending({ size: 1 })).toBeNull();
  });
});
