import type { DatabaseSync } from 'node:sqlite';
import type { EffectivePermissionContext } from '../../src/engine/authorization.ts';
import { wasSentBack, type HeldDrafts } from '../../src/engine/approvals.ts';
import type { InvoiceRecord } from '../../src/engine/types.ts';
import { prepareCached } from '../db.ts';
import { authorizeInvoicePosting, resolveActorAuth } from './actorAuthorization.ts';
import { getDefaultWarehouseId, HttpServiceError, mayDiscardDraft, type LifecycleActor } from './invoiceLifecycleService.ts';
import { loadPurchaseDifferences, purchaseCheckedPerson } from './purchaseDifferenceService.ts';

/**
 * Of the drafts this person sees, those that wait for somebody else: the very check the posting itself
 * runs, asked beforehand. Outside the shift it still counts as theirs, because that changes with the clock
 * while the screen stays as it is; the posting refuses it then. Undefined when none is held.
 */
export function heldDraftsFor(
  db: DatabaseSync,
  actor: LifecycleActor,
  invoices: readonly InvoiceRecord[],
  auth?: EffectivePermissionContext
): HeldDrafts | undefined {
  // Turning a quotation or an order into an invoice posts it, so the same holds for them.
  const drafts = invoices.filter((inv) => inv.status === 'draft' && !wasSentBack(inv));
  if (drafts.length === 0) return undefined;
  const ctx = auth ?? resolveActorAuth(db, actor);
  const differences = drafts.some((d) => d.linesCorrectedBy === actor.userId) ? loadPurchaseDifferences(db, actor.businessId) : null;
  const held: HeldDrafts = {};
  for (const draft of drafts) {
    const party = prepareCached(
      db,
      'SELECT customer_group AS grp, assigned_salesperson_id AS seller FROM parties WHERE id = ? AND business_id = ?'
    ).get(draft.partyId, actor.businessId) as { grp: string | null; seller: string | null } | undefined;
    try {
      authorizeInvoicePosting(
        db,
        actor,
        {
          type: draft.type,
          amountRial: draft.grandTotalRial,
          warehouseId: draft.warehouseId ?? (draft.docKind && draft.docKind !== 'invoice' ? getDefaultWarehouseId(db, actor.businessId) : undefined),
          customerGroupId: party?.grp || undefined,
          creatorUserId: purchaseCheckedPerson(draft, actor.userId, differences?.has(draft.id) ?? false),
        },
        { ctx, atAnyHour: true }
      );
    } catch (err) {
      if (!(err instanceof HttpServiceError)) throw err;
      held[draft.id] = {
        reasonFa: err.message,
        mayDiscard: mayDiscardDraft(ctx, actor.userId, { type: draft.type, createdBy: draft.createdBy, seller: party?.seller ?? null }),
      };
    }
  }
  return Object.keys(held).length > 0 ? held : undefined;
}
