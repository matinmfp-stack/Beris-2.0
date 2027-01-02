import express, { type Express, type RequestHandler, type Response } from 'express';
import { FILE_CHUNK_BYTES } from '../../src/types/conversations.ts';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { db } from '../db.ts';
import { completeUploadTx, discardUploadTx, openFile, putChunkTx, startUploadTx, uploadTicket } from '../services/conversationFiles.ts';
import {
  editMessageTx,
  listBookmarks,
  listConversations,
  listPins,
  markConversationReadTx,
  messageRevisions,
  moveMessageTx,
  movePlaces,
  openDirectConversationTx,
  postMessageTx,
  readConversation,
  recordTalkInfo,
  removeMessageTx,
  searchConversations,
  setBookmarkTx,
  setPinTx,
  setReactionTx,
} from '../services/conversationService.ts';
import { HttpServiceError, type LifecycleActor } from '../services/invoiceLifecycleService.ts';

/** What the service refused is told as it is; anything else is not the caller's to read. */
function refuse(res: Response, err: unknown): void {
  if (err instanceof HttpServiceError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  console.error('[conversations]', err);
  res.status(500).json({ error: 'کار انجام نشد. دوباره تلاش کن.' });
}

const actorOf = (req: AuthenticatedRequest): LifecycleActor => {
  const s = req.session!;
  return { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role };
};

const MINUTE_MS = 60_000;
/** A count of what one person did in the last minute. The count is theirs, not their office's address. */
function perMinute(limit: number): (actor: LifecycleActor, now?: number) => boolean {
  const times = new Map<string, number[]>();
  return (actor, now = Date.now()) => {
    const key = `${actor.businessId}\n${actor.userId}`;
    const recent = (times.get(key) ?? []).filter((at) => at > now - MINUTE_MS);
    if (recent.length >= limit) {
      times.set(key, recent);
      return false;
    }
    recent.push(now);
    times.set(key, recent);
    if (times.size > 5000) for (const [k, at] of times) if (at[at.length - 1] <= now - MINUTE_MS) times.delete(k);
    return true;
  };
}
/** One person may write this many messages in a minute, */
const mayWriteNow = perMinute(40);
/** begin this many files, */
const mayUploadNow = perMinute(30);
/** ask for this many direct conversations, */
const mayOpenNow = perMinute(20);
/** put or take this many reactions, pins and bookmarks, */
const mayMarkNow = perMinute(60);
/** search this many times, */
const maySearchNow = perMinute(30);
/** and take this many messages to another conversation. */
const mayMoveNow = perMinute(20);

/** One piece of a file, as bytes. Read only after the caller is known, and never more than one piece. */
const readPiece = express.raw({ type: 'application/octet-stream', limit: FILE_CHUNK_BYTES });
const pieceBody: RequestHandler = (req, res, next) =>
  readPiece(req, res, (err?: unknown) => {
    if (!err) return next();
    const tooLarge = (err as { status?: number }).status === 413;
    res.status(tooLarge ? 413 : 400).json({ error: tooLarge ? 'این تکه از فایل بزرگ‌تر از اندازه است.' : 'این تکه از فایل درست نرسید.' });
  });

/**
 * Conversations of work groups, of a few colleagues and of single records. Every route only asks who
 * is calling; whether that person reads or writes a conversation is decided in conversationService,
 * which asks the group itself, looks for the person among the conversation's own people, or asks
 * whether they may see the record, each time.
 */
export function registerConversationRoutes(app: Express): void {
  const answer = (status: number, work: (actor: LifecycleActor, req: AuthenticatedRequest) => unknown) =>
    (req: AuthenticatedRequest, res: Response): void => {
      try {
        res.status(status).json(work(actorOf(req), req));
      } catch (err) {
        refuse(res, err);
      }
    };

  app.get('/api/conversations', requireAuth, answer(200, (actor) => ({ conversations: listConversations(db, actor) })));

  // The conversation of the caller with a few colleagues: the one they have, or a new one.
  app.post('/api/conversations/direct', requireAuth, (req: AuthenticatedRequest, res) => {
    const actor = actorOf(req);
    if (!mayOpenNow(actor)) {
      res.status(429).json({ error: 'چند گفت‌وگو پشت سر هم خواسته شد. چند لحظه صبر کنید.' });
      return;
    }
    try {
      res.status(200).json({ conversation: openDirectConversationTx(db, actor, { userIds: (req.body ?? {}).userIds }) });
    } catch (err) {
      refuse(res, err);
    }
  });

  // What the caller kept for themselves, in the conversations they read now. Nobody else has a door to it.
  app.get('/api/conversations/bookmarks', requireAuth, answer(200, (actor) => ({ bookmarks: listBookmarks(db, actor) })));

  // Searching what was said, in what the caller reads now and nowhere else. `in` narrows it to one conversation.
  app.get('/api/conversations/search', requireAuth, (req: AuthenticatedRequest, res) => {
    const actor = actorOf(req);
    if (!maySearchNow(actor)) {
      res.status(429).json({ error: 'جست‌وجوها پشت سر هم شد. چند لحظه صبر کنید.' });
      return;
    }
    try {
      res.json(searchConversations(db, actor, { q: req.query.q, conversationId: req.query.in, before: req.query.before, limit: req.query.limit }));
    } catch (err) {
      refuse(res, err);
    }
  });

  // The conversation of one record (a customer or supplier, an invoice, a product, a task), for whoever may see the record.
  app.get('/api/conversations/record/:type/:recordId', requireAuth, answer(200, (actor, req) =>
    recordTalkInfo(db, actor, req.params.type, req.params.recordId)
  ));

  app.get('/api/conversations/:id/messages', requireAuth, answer(200, (actor, req) =>
    readConversation(db, actor, req.params.id, { beforeSeq: req.query.before, afterSeq: req.query.after, limit: req.query.limit })
  ));

  app.post('/api/conversations/:id/messages', requireAuth, (req: AuthenticatedRequest, res) => {
    const actor = actorOf(req);
    if (!mayWriteNow(actor)) {
      res.status(429).json({ error: 'پیام‌ها پشت سر هم فرستاده شد. چند لحظه صبر کنید و دوباره بفرستید.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      res.status(201).json({
        message: postMessageTx(db, actor, req.params.id, {
          body: body.body,
          replyToSeq: body.replyToSeq,
          mentionUserIds: body.mentionUserIds,
          fileIds: body.fileIds,
          clientKey: body.clientKey,
        }),
      });
    } catch (err) {
      refuse(res, err);
    }
  });

  app.post('/api/conversations/:id/read', requireAuth, answer(200, (actor, req) =>
    markConversationReadTx(db, actor, req.params.id, (req.body ?? {}).seq)
  ));

  app.patch('/api/conversations/messages/:messageId', requireAuth, answer(200, (actor, req) => ({
    message: editMessageTx(db, actor, req.params.messageId, { body: (req.body ?? {}).body }),
  })));

  app.delete('/api/conversations/messages/:messageId', requireAuth, answer(200, (actor, req) => ({
    message: removeMessageTx(db, actor, req.params.messageId),
  })));

  app.get('/api/conversations/messages/:messageId/revisions', requireAuth, answer(200, (actor, req) => ({
    revisions: messageRevisions(db, actor, req.params.messageId),
  })));

  // Taking a message to another conversation. Who may, and where to, is the service's answer; asking where is free.
  app.get('/api/conversations/messages/:messageId/move-places', requireAuth, answer(200, (actor, req) => ({
    places: movePlaces(db, actor, req.params.messageId),
  })));
  app.post('/api/conversations/messages/:messageId/move', requireAuth, (req: AuthenticatedRequest, res) => {
    const actor = actorOf(req);
    if (!mayMoveNow(actor)) {
      res.status(429).json({ error: 'پیام‌ها پشت سر هم جابه‌جا شد. چند لحظه صبر کنید و دوباره تلاش کنید.' });
      return;
    }
    try {
      res.status(200).json({ message: moveMessageTx(db, actor, req.params.messageId, { toConversationId: (req.body ?? {}).toConversationId }) });
    } catch (err) {
      refuse(res, err);
    }
  });

  // A reaction, a pin and a bookmark on one message. Each is put or taken by the same door, so doing it twice changes nothing.
  const mark = (work: (actor: LifecycleActor, messageId: string, body: Record<string, unknown>) => unknown) =>
    (req: AuthenticatedRequest, res: Response): void => {
      const actor = actorOf(req);
      if (!mayMarkNow(actor)) {
        res.status(429).json({ error: 'چند کار پشت سر هم خواسته شد. چند لحظه صبر کنید.' });
        return;
      }
      try {
        res.status(200).json({ message: work(actor, req.params.messageId, (req.body ?? {}) as Record<string, unknown>) });
      } catch (err) {
        refuse(res, err);
      }
    };
  app.put('/api/conversations/messages/:messageId/reaction', requireAuth, mark((actor, id, body) =>
    setReactionTx(db, actor, id, { emoji: body.emoji, on: body.on })
  ));
  app.put('/api/conversations/messages/:messageId/pin', requireAuth, mark((actor, id, body) => setPinTx(db, actor, id, { on: body.on })));
  app.put('/api/conversations/messages/:messageId/bookmark', requireAuth, mark((actor, id, body) => setBookmarkTx(db, actor, id, { on: body.on })));

  app.get('/api/conversations/:id/pins', requireAuth, answer(200, (actor, req) => ({ pins: listPins(db, actor, req.params.id) })));

  // Files. All of them sit under /api/conversations, so a file on its way moves nobody's screen.
  app.post('/api/conversations/:id/files', requireAuth, (req: AuthenticatedRequest, res) => {
    const actor = actorOf(req);
    if (!mayUploadNow(actor)) {
      res.status(429).json({ error: 'فایل‌ها پشت سر هم فرستاده شد. چند لحظه صبر کنید و دوباره بفرستید.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    try {
      res.status(201).json({
        upload: startUploadTx(db, actor, req.params.id, {
          name: body.name, size: body.size, voice: body.voice, durationMs: body.durationMs, clientKey: body.clientKey,
        }),
      });
    } catch (err) {
      refuse(res, err);
    }
  });

  app.get('/api/conversations/files/:fileId/upload', requireAuth, answer(200, (actor, req) => ({
    upload: uploadTicket(db, actor, req.params.fileId),
  })));

  app.put('/api/conversations/files/:fileId/chunks/:index', requireAuth, pieceBody, answer(200, (actor, req) => ({
    // Anything that did not come as bytes is not a piece: the service refuses it.
    upload: putChunkTx(db, actor, req.params.fileId, /^\d{1,4}$/.test(req.params.index) ? Number(req.params.index) : -1, Buffer.isBuffer(req.body) ? req.body : null),
  })));

  app.post('/api/conversations/files/:fileId/complete', requireAuth, answer(200, (actor, req) => ({
    file: completeUploadTx(db, actor, req.params.fileId),
  })));

  app.delete('/api/conversations/files/:fileId', requireAuth, answer(200, (actor, req) => {
    discardUploadTx(db, actor, req.params.fileId);
    return { ok: true };
  }));

  // Handing a file out. It leaves as something to keep: the browser is told not to guess what it is,
  // not to open it as a page of this site, and not to keep a copy for the next person at this computer.
  app.get('/api/conversations/files/:fileId', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const open = openFile(db, actorOf(req), req.params.fileId);
      const name = encodeURIComponent(open.file.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      res.status(200).set({
        'Content-Type': open.file.mime,
        'Content-Length': String(open.file.size),
        'Content-Disposition': `attachment; filename*=UTF-8''${name}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      for (const bytes of open.bytes()) res.write(bytes);
      res.end();
    } catch (err) {
      refuse(res, err);
    }
  });
}
