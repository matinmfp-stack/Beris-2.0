import type { MessageFile, UploadTicket } from '../types/conversations.ts';

/**
 * Sending a file to a conversation and taking one from it.
 *
 * A file goes in pieces. How much has been sent is what the server says it holds, never a guess. A
 * piece that did not arrive is tried a few times; if the connection stays down the caller is told so,
 * and calling again with the same key goes on from the pieces that arrived.
 */
export class UploadError extends Error {
  /** True when trying again may work (the connection, a busy server); false when the server will not have this file. */
  readonly again: boolean;
  constructor(message: string, again: boolean) {
    super(message);
    this.name = 'UploadError';
    this.again = again;
  }
}

const NO_LINE = 'فایل نرسید. اتصال را ببینید و دوباره تلاش کنید.';
const PIECE_TRIES = 3;
const PIECE_TIMEOUT_MS = 45_000;

export interface UploadOptions {
  token: string;
  conversationId: string;
  file: Blob;
  name: string;
  /** Made once for this file on this device; the same key goes on with the same file. */
  clientKey: string;
  /** A recording made in the app. */
  voice?: boolean;
  durationMs?: number;
  /** The server has named the file; from here on it can be called off there too. */
  onBegun?: (fileId: string) => void;
  /** Bytes the server holds so far. */
  onProgress?: (sentBytes: number) => void;
  signal?: AbortSignal;
  /** The pause between tries of one piece; replaced in tests. */
  wait?: (ms: number) => Promise<void>;
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const called = (signal?: AbortSignal): boolean => Boolean(signal?.aborted);
const calledOff = (): DOMException => new DOMException('The upload was called off.', 'AbortError');

/** One request. A refusal of the server comes back as its own words; a dead line as something to try again. */
async function ask<T>(url: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
  if (called(signal)) throw calledOff();
  const controller = new AbortController();
  const stop = () => controller.abort();
  signal?.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, PIECE_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: controller.signal });
  } catch {
    if (called(signal)) throw calledOff();
    throw new UploadError(NO_LINE, true);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // Not an answer of this server (a proxy's page, a cut line).
  }
  if (res.ok && body && typeof body === 'object') return body as T;
  const said = body && typeof body === 'object' && typeof (body as { error?: unknown }).error === 'string' ? (body as { error: string }).error : '';
  // Busy or broken for the moment. "No room left" is not a thing of the moment.
  const later = res.ok || res.status === 429 || res.status === 408 || (res.status >= 500 && res.status !== 507);
  throw new UploadError(said || NO_LINE, later);
}

export async function uploadFile(options: UploadOptions): Promise<MessageFile> {
  const { token, conversationId, file, name, clientKey, signal, onProgress } = options;
  const wait = options.wait ?? pause;
  const auth = { Authorization: `Bearer ${token}` };
  const json = { ...auth, 'Content-Type': 'application/json' };

  const begun = await ask<{ upload: UploadTicket }>(
    `/api/conversations/${encodeURIComponent(conversationId)}/files`,
    {
      method: 'POST',
      headers: json,
      body: JSON.stringify({
        name,
        size: file.size,
        ...(options.voice ? { voice: true } : {}),
        ...(options.durationMs !== undefined ? { durationMs: options.durationMs } : {}),
        clientKey,
      }),
    },
    signal
  );
  const ticket = begun.upload;
  options.onBegun?.(ticket.id);
  const sizeOf = (index: number): number => Math.min(ticket.chunkBytes, file.size - index * ticket.chunkBytes);
  const have = new Set(ticket.have);
  let sent = [...have].reduce((sum, index) => sum + sizeOf(index), 0);
  onProgress?.(sent);

  const at = `/api/conversations/files/${encodeURIComponent(ticket.id)}`;
  for (let index = 0; index < ticket.chunkCount && !ticket.ready; index++) {
    if (have.has(index)) continue;
    const piece = file.slice(index * ticket.chunkBytes, (index + 1) * ticket.chunkBytes);
    for (let tries = 1; ; tries++) {
      try {
        await ask(`${at}/chunks/${index}`, { method: 'PUT', headers: { ...auth, 'Content-Type': 'application/octet-stream' }, body: piece }, signal);
        break;
      } catch (err) {
        if (!(err instanceof UploadError) || !err.again || tries >= PIECE_TRIES) throw err;
        await wait(400 * tries * tries);
        if (called(signal)) throw calledOff();
      }
    }
    sent += piece.size;
    onProgress?.(sent);
  }

  const done = await ask<{ file: MessageFile }>(`${at}/complete`, { method: 'POST', headers: json, body: '{}' }, signal);
  return done.file;
}

/** The sender took a file off before sending. If the server is not reached, it forgets the file by itself in a day. */
export async function discardUpload(token: string, fileId: string): Promise<void> {
  try {
    await fetch(`/api/conversations/files/${encodeURIComponent(fileId)}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  } catch {
    // Nothing to tell anybody.
  }
}

/**
 * Pictures and recordings of one open conversation, kept in the browser's memory so each is asked for
 * once. It belongs to one sign-in and is emptied when the conversation is left: nothing of it is there
 * for the next person at this computer.
 */
export class FileUrls {
  private readonly token: string;
  private readonly held = new Map<string, Promise<string>>();
  constructor(token: string) {
    this.token = token;
  }

  get(fileId: string): Promise<string> {
    const known = this.held.get(fileId);
    if (known) return known;
    const url = fetchFileBlob({ token: this.token, fileId }).then((blob) => URL.createObjectURL(blob));
    this.held.set(fileId, url);
    // What was not handed over is asked for again next time.
    url.catch(() => this.held.delete(fileId));
    return url;
  }

  drop(): void {
    for (const url of this.held.values()) void url.then((made) => URL.revokeObjectURL(made), () => undefined);
    this.held.clear();
  }
}

/** The bytes of a file of a message, asked with the sign-in. The server decides at that moment whether this person gets it. */
export async function fetchFileBlob({ token, fileId, signal }: { token: string; fileId: string; signal?: AbortSignal }): Promise<Blob> {
  const res = await fetch(`/api/conversations/files/${encodeURIComponent(fileId)}`, { headers: { Authorization: `Bearer ${token}` }, signal });
  if (res.ok) return res.blob();
  let said = '';
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') said = body.error;
  } catch {
    // Not an answer of this server.
  }
  throw new Error(said || 'فایل دریافت نشد. دوباره تلاش کنید.');
}
