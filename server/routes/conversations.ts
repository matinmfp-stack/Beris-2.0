import type { Express, Response } from 'express';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { db } from '../db.ts';
import {
  editMessageTx,
  listConversations,
  markConversationReadTx,
  messageRevisions,
  postMessageTx,
  readConversation,
  removeMessageTx,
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

/** One person may write this many messages in a minute; the count is theirs, not their office's address. */
const WRITES_PER_MINUTE = 40;
const MINUTE_MS = 60_000;
const writes = new Map<string, number[]>();
function mayWriteNow(actor: LifecycleActor, now = Date.now()): boolean {
  const key = `${actor.businessId}\n${actor.userId}`;
  const recent = (writes.get(key) ?? []).filter((at) => at > now - MINUTE_MS);
  if (recent.length >= WRITES_PER_MINUTE) {
    writes.set(key, recent);
    return false;
  }
  recent.push(now);
  writes.set(key, recent);
  if (writes.size > 5000) for (const [k, times] of writes) if (times[times.length - 1] <= now - MINUTE_MS) writes.delete(k);
  return true;
}

/**
 * Conversations of work groups. Every route only asks who is calling; whether that person reads or
 * writes a conversation is decided in conversationService, which asks the group itself each time.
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
}
