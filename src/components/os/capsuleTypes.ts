/**
 * What the living island can be told: one shape for every event of the app, whoever sends it.
 * Who sees it is decided by its audience and permission, whose turn it is by its tier
 * (src/components/island/activityPresentation.ts). Amounts are integer rial from the engine or server.
 */

export type CapsuleEventKind =
  | 'command'
  | 'document'
  | 'cheque'
  | 'stock'
  | 'reminder'
  | 'approval'
  | 'sync'
  | 'system';

export type CapsulePriority = 'background' | 'normal' | 'attention';

export interface CapsuleDraftField {
  label: string;
  value: string;
  confidence?: number;
  sourceId?: string;
}

export interface CapsuleAction {
  id: string;
  label: string;
  intent: 'primary' | 'secondary';
  permission?: string;
}

export interface CapsuleAudience {
  businessIds?: string[];
  userIds?: string[];
  workspaceIds?: string[];
  officeIds?: string[];
  warehouseIds?: string[];
}

export type CapsuleActivityStatus = 'active' | 'paused' | 'completed' | 'failed' | 'dismissed';
export type CapsulePrivacy = 'summary' | 'private';

/** Which face of the island reads this event; without one it is read by its contents. */
export type IslandFaceId =
  | 'voice'
  | 'think'
  | 'message'
  | 'timer'
  | 'timerEnd'
  | 'plan'
  | 'offline'
  | 'news'
  | 'waiting';

/** The `permission` of what concerns only this person on this device: their timer, their own save, their voice. */
export const SELF = 'self';

/**
 * 0 they are talking to Beris, 1 the result of what they did, 2 waits for their decision, 3 work that is running,
 * 4 something is due, 5 news.
 */
export type IslandTier = 0 | 1 | 2 | 3 | 4 | 5;

/** How much the person wants to hear: 0 only their own results, 1 the usual, 2 news as well. */
export type IslandPresence = 0 | 1 | 2;

export interface CapsuleEvent {
  id: string;
  kind: CapsuleEventKind;
  priority: CapsulePriority;
  title: string;
  subtitle?: string;
  /** 0..1 from a real job — never fabricated. */
  progress?: number;
  /** 0..1 extraction/model confidence when supplied by engine/OCR. */
  confidence?: number;
  draft?: {
    ref: string;
    docKind?: 'invoice' | 'quote' | 'order' | 'cheque' | 'policy';
    fields: CapsuleDraftField[];
    total?: { amountRial: number; sourceId: string };
  };
  /** Optional single clarifying question for low-confidence fields. */
  question?: { text: string; options: string[] };
  /** Sourced summary lines for `answer` state (≤3). */
  items?: Array<{ label: string; value: string; sourceId?: string }>;
  /** Invoice ID eligible for reversing-entry undo after confirmation. */
  undoInvoiceId?: string;
  /** Deterministic source trace label shown when user taps «منبع». */
  sourceLabel?: string;
  actions: CapsuleAction[];
  expiresMs?: number;
  /** Optional lifecycle metadata; older producers remain valid during migration. */
  status?: CapsuleActivityStatus;
  startedAtIso?: string;
  updatedAtIso?: string;
  audience?: CapsuleAudience;
  privacy?: CapsulePrivacy;
  face?: IslandFaceId;
  tier?: IslandTier;
  /** The person started it themselves, so it goes before others of its tier and needs no settling. */
  own?: boolean;
  /** The server permission that reading this event needs, or SELF. Without one it is shown to nobody. */
  permission?: string;
  /** The least «میزان حضور» at which it is shown; by default the tier decides. */
  presence?: IslandPresence;
  /** What would make a dismissed event worth telling again: its amount, date or stock. */
  signature?: string;
  tone?: 'success' | 'error' | 'info';
  /** The server-owned record destination; a UI deep link is not an authorization grant. */
  target?: { pillar: string; subTarget?: string; recordId?: string; category?: 'customers' | 'suppliers' | 'products' | 'invoices' | 'orders' | 'documents' | 'tasks' | 'payments' | 'checks' | 'employees' | 'activities'; title?: string; subtitle?: string };
}

/** Filter capsule actions against server-derived permission keys. */
export function filterPermittedCapsuleActions(
  actions: CapsuleAction[],
  grantedPermissions?: ReadonlySet<string> | null
): CapsuleAction[] {
  if (!grantedPermissions) {
    // When caller does not supply an explicit permission set, hide actions that explicitly require one
    return actions.filter((action) => !action.permission);
  }
  return actions.filter(
    (action) => !action.permission || grantedPermissions.has(action.permission)
  );
}
