import type { Express, Response } from 'express';
import type { SpaceKind, SpaceLinkType, SpaceRole } from '../../src/types/spaces.ts';
import { type AuthenticatedRequest, requireAuth } from '../auth.ts';
import { db } from '../db.ts';
import { HttpServiceError, type LifecycleActor } from '../services/invoiceLifecycleService.ts';
import {
  archiveSpaceTx,
  createSpaceTx,
  listSpaces,
  removeSpaceMemberTx,
  restoreSpaceTx,
  setSpaceMemberTx,
  spaceSetup,
  updateSpaceTx,
} from '../services/spaceService.ts';
import { executeIdempotentMutation } from '../services/transaction.ts';

/** What the service refused is told as it is; anything else is not the caller's to read. */
function refuse(res: Response, err: unknown): void {
  if (err instanceof HttpServiceError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  console.error('[spaces]', err);
  res.status(500).json({ error: 'کار انجام نشد. دوباره تلاش کن.' });
}

const actorOf = (req: AuthenticatedRequest): LifecycleActor => {
  const s = req.session!;
  return { userId: s.userId, businessId: s.businessId, name: s.name, role: s.role };
};

/**
 * Work groups. Every route only asks who is calling; what that person may do in a group is decided in
 * spaceService, which never takes the caller's word for their role, business or place in the group.
 */
export function registerSpaceRoutes(app: Express): void {
  const answer = (status: number, work: (actor: LifecycleActor, req: AuthenticatedRequest) => unknown) =>
    (req: AuthenticatedRequest, res: Response): void => {
      try {
        res.status(status).json(work(actorOf(req), req));
      } catch (err) {
        refuse(res, err);
      }
    };

  app.get('/api/spaces', requireAuth, answer(200, (actor) => ({ spaces: listSpaces(db, actor) })));

  // Who can be put in a group, what this person may make, and the groups the business's shape calls for.
  app.get('/api/spaces/setup', requireAuth, answer(200, (actor) => spaceSetup(db, actor)));

  app.post('/api/spaces', requireAuth, (req: AuthenticatedRequest, res) => {
    const actor = actorOf(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const linked = body.linked as { type?: unknown; id?: unknown } | undefined;
    try {
      const result = executeIdempotentMutation(db, {
        businessId: actor.businessId,
        idempotencyKey: req.header('Idempotency-Key'),
        method: req.method,
        path: req.path,
        execute: () => ({
          statusCode: 201,
          body: {
            space: createSpaceTx(db, actor, {
              name: String(body.name ?? ''),
              kind: String(body.kind ?? '') as SpaceKind,
              purpose: typeof body.purpose === 'string' ? body.purpose : undefined,
              memberUserIds: Array.isArray(body.memberUserIds) ? body.memberUserIds.map(String) : undefined,
              linked: linked && typeof linked === 'object' ? { type: String(linked.type) as SpaceLinkType, id: String(linked.id ?? '') } : undefined,
              originKey: typeof body.originKey === 'string' ? body.originKey : undefined,
            }),
          },
        }),
      });
      res.status(result.statusCode).json(result.body);
    } catch (err) {
      refuse(res, err);
    }
  });

  app.patch('/api/spaces/:id', requireAuth, answer(200, (actor, req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    return { space: updateSpaceTx(db, actor, req.params.id, { name: body.name, purpose: body.purpose }) };
  }));

  app.put('/api/spaces/:id/members/:userId', requireAuth, answer(200, (actor, req) => ({
    space: setSpaceMemberTx(db, actor, req.params.id, req.params.userId, String((req.body ?? {}).role ?? 'member') as SpaceRole),
  })));

  app.delete('/api/spaces/:id/members/:userId', requireAuth, answer(200, (actor, req) =>
    removeSpaceMemberTx(db, actor, req.params.id, req.params.userId)
  ));

  app.post('/api/spaces/:id/archive', requireAuth, answer(200, (actor, req) => ({ space: archiveSpaceTx(db, actor, req.params.id) })));
  app.post('/api/spaces/:id/restore', requireAuth, answer(200, (actor, req) => ({ space: restoreSpaceTx(db, actor, req.params.id) })));
}
