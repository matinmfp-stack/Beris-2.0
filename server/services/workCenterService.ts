import type { DatabaseSync } from 'node:sqlite';
import { humanizeAuditText } from '../../src/engine/auditText.ts';
import {
  invoiceConfirmPermissions,
  isWarehouseAllowedFailClosed,
  type EffectivePermissionContext,
} from '../../src/engine/authorization.ts';
import { awaitsApproval, freeOfChargeLines } from '../../src/engine/approvals.ts';
import { jalaliDateLabel, todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type {
  HandoffOperation,
  LifecycleStage,
  PayrollRun,
  PodHandoffItem,
  RoleId,
  SourceTrace as DocumentSourceTrace,
  UserPolicy,
} from '../../src/engine/osContracts.ts';
import { toPersianDigits } from '../../src/engine/persian.ts';
import { evaluateSegregationOfDuties } from '../../src/engine/segregationOfDuties.ts';
import {
  buildOcrDocumentDraft,
  deriveDefaultHandoffStateFromStage,
  deriveStageFromHandoffState,
  evaluateUserPolicyAction,
  HANDOFF_OPERATION_TRANSITIONS,
  hasPayrollAccess,
  isWithinShiftWindow,
  PAYROLL_STATUS_FA,
  payrollPeriodLabel,
  userRoleToRoleId,
} from '../../src/engine/policies.ts';
import type {
  ApprovalRequest,
  InvoiceRecord,
  OcrReviewItem,
  UserRole,
} from '../../src/engine/types.ts';
import type {
  AiMission,
  AiMissionStatus,
  ApprovalDomainKind,
  EnhancedPodHandoff,
  HandoffActionState,
  HistoryEvent,
  InboxItemKind,
  InboxViewFilter,
  SlaInfo,
  WorkActivityEvent,
  WorkApprovalItem,
  WorkCenterCounts,
  WorkCenterInboxItem,
  WorkCenterInboxResponse,
  WorkloadEntry,
  WorkNotification,
  TaskPerson,
  TaskPersonRole,
  TaskSetup,
  TaskStep,
  WorkPriority,
  WorkTask,
  WorkTaskStatus,
} from '../../src/types/workCenter.ts';
import { conversationIdOfRecord, type RecordRef } from '../../src/types/conversations.ts';
import { executeAiCommandMission } from '../ai/commandCenter/commandEngine.ts';
import { insertAuditLogRow, loadUserPolicyRow } from '../db.ts';
import { NOTHING_FOUND_FA, runAutomationCheck } from './automationCheck.ts';
import {
  confirmDraftInvoiceTx,
  findReviewItemSubmitter,
  HttpServiceError,
  type LifecycleActor,
} from './invoiceLifecycleService.ts';
import { transitionPayrollRunTx } from './osOperationsService.ts';
import { loadPurchaseDifferences, purchaseCheckedPerson } from './purchaseDifferenceService.ts';
import {
  assertActorPermission,
  assertCanPrepareInvoice,
  authorizeInvoicePosting,
  effectiveRoleOf,
  enforceSegregationOfDuties,
  resolveActorAuth,
  sodAudit,
} from './actorAuthorization.ts';
import { seenRecord, seenRecords } from './recordConversations.ts';
import { canSeeAuditEntry, canSeeInvoice, canSeeReviewItem } from './recordVisibility.ts';
import { readableSpaces, spaceAccessFor, spaceNameOf } from './spaceService.ts';
import { givingTie, taskReceivers, workingColleague, type Colleague } from './taskGiving.ts';
import { runInTransaction } from './transaction.ts';
import { getUserScopedWorkspaceSnapshot } from './workspaceScopeService.ts';

export const TASK_TRANSITIONS: Record<WorkTaskStatus, WorkTaskStatus[]> = {
  open: ['accepted', 'in_progress', 'blocked', 'waiting', 'declined', 'cancelled'],
  accepted: ['in_progress', 'blocked', 'waiting', 'completed', 'returned', 'cancelled'],
  in_progress: ['blocked', 'waiting', 'completed', 'returned', 'cancelled'],
  blocked: ['open', 'accepted', 'in_progress', 'waiting', 'returned', 'cancelled'],
  waiting: ['accepted', 'in_progress', 'blocked', 'completed', 'returned', 'cancelled'],
  // Back with whoever gave it: they take it themself or call it off. Handing it to somebody else is `giveWorkTaskTx`.
  declined: ['accepted', 'cancelled'],
  returned: ['accepted', 'cancelled'],
  completed: [],
  cancelled: ['open'],
};

const VALID_PRIORITIES = new Set<WorkPriority>(['critical', 'high', 'medium', 'low']);
const VALID_TASK_STATUSES = new Set<WorkTaskStatus>([
  'open',
  'accepted',
  'in_progress',
  'blocked',
  'waiting',
  'declined',
  'returned',
  'completed',
  'cancelled',
]);
/** A task that is over: nothing more is done to it. */
export const isOver = (status: WorkTaskStatus): boolean => status === 'completed' || status === 'cancelled';
export const MAX_TASK_STEPS = 50;

const PRIORITY_SCORE_BASE: Record<WorkPriority, number> = {
  critical: 90,
  high: 70,
  medium: 45,
  low: 20,
};

const TASK_STATUS_LABEL_FA: Record<WorkTaskStatus, string> = {
  open: 'باز',
  accepted: 'پذیرفته‌شده',
  in_progress: 'در حال انجام',
  blocked: 'مسدود / دارای مانع',
  waiting: 'در انتظار',
  declined: 'نپذیرفته',
  returned: 'برگشته',
  completed: 'تکمیل‌شده',
  cancelled: 'لغوشده',
};

const HANDOFF_STATE_LABEL_FA: Record<HandoffActionState, string> = {
  draft: 'پیش‌نویس',
  sent: 'ارسال‌شده',
  received: 'دریافت‌شده',
  accepted: 'پذیرفته‌شده',
  in_progress: 'در حال انجام',
  completed: 'تکمیل‌شده',
  rejected: 'ردشده',
  reassigned: 'واگذارشده',
  returned: 'برگشت‌خورده',
  cancelled: 'لغوشده',
};

const MISSION_STATUS_LABEL_FA: Record<AiMissionStatus, string> = {
  queued: 'در صف',
  running: 'در حال اجرا',
  waiting_approval: 'در انتظار تأیید',
  paused: 'متوقف',
  completed: 'تکمیل‌شده',
  failed: 'خطا در اجرا',
  cancelled: 'لغوشده',
};

/** A rule only looks at the records, so its run is never «تکمیل‌شده» as if the work in its name had been done. */
function missionStatusLabelFa(mission: AiMission): string {
  if (!mission.sourceAutomationId || mission.status !== 'completed') return MISSION_STATUS_LABEL_FA[mission.status];
  return mission.outputRefs[0]?.label.startsWith(NOTHING_FOUND_FA) ? NOTHING_FOUND_FA : 'بررسی انجام شد';
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getEffectiveRoleId(db: DatabaseSync, actor: LifecycleActor): {
  roleId: RoleId;
  policy: UserPolicy | null;
  auth: EffectivePermissionContext;
} {
  const policy = loadUserPolicyRow(db, actor.businessId, actor.userId);
  const auth = resolveActorAuth(db, actor);
  return { roleId: effectiveRoleOf(auth), policy, auth };
}

function isPrivilegedRole(roleId: RoleId): boolean {
  return roleId === 'admin' || roleId === 'accountant';
}

function isSensitiveHrEvent(text: string): boolean {
  return /حقوق|دستمزد|payroll|مالیات|tax|بکاپ|backup|سیاست دسترسی|user_policy/i.test(text);
}

function getUsersMap(db: DatabaseSync, businessId: string): Map<string, { id: string; name: string; role: UserRole }> {
  const rows = db
    .prepare('SELECT id, name, role FROM users WHERE business_id = ?')
    .all(businessId) as Array<{ id: string; name: string; role: UserRole }>;
  return new Map(rows.map((r) => [r.id, r]));
}

function getWarehousesMap(db: DatabaseSync, businessId: string): Map<string, { id: string; name: string }> {
  const rows = db
    .prepare('SELECT id, name FROM warehouses WHERE business_id = ?')
    .all(businessId) as Array<{ id: string; name: string }>;
  return new Map(rows.map((r) => [r.id, r]));
}

function getPodsMap(db: DatabaseSync, businessId: string): Map<string, { id: string; nameFa: string; memberUserIds: string[] }> {
  const rows = db
    .prepare('SELECT id, name_fa, member_user_ids_json FROM work_pods WHERE business_id = ?')
    .all(businessId) as Array<{ id: string; name_fa: string; member_user_ids_json: string }>;
  return new Map(
    rows.map((r) => [
      r.id,
      { id: r.id, nameFa: r.name_fa, memberUserIds: safeJsonParse<string[]>(r.member_user_ids_json, []) },
    ])
  );
}

/** Per-request lookups loaded once by getWorkCenterInbox and passed down to the list readers. */
interface InboxReadCtx {
  roleId: RoleId;
  policy: UserPolicy | null;
  auth: EffectivePermissionContext;
  usersMap: Map<string, { id: string; name: string; role: UserRole }>;
  podsMap: Map<string, { id: string; nameFa: string; memberUserIds: string[] }>;
}

function sanitizeIsoDate(input?: string | null): string | undefined {
  if (!input) return undefined;
  const trimmed = String(input).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  return undefined;
}

/** «۴۸۰ ساعت» says nothing to a person; from two days on, days do. */
const spanFa = (hours: number): string =>
  hours < 48 ? `${toPersianDigits(hours)} ساعت` : `${toPersianDigits(Math.round(hours / 24))} روز`;

export function computeSlaInfo(params: {
  dueDateIso?: string;
  createdAtIso: string;
  isCompleted: boolean;
  policy: UserPolicy | null;
  nowDate?: Date;
}): SlaInfo {
  const now = params.nowDate ?? new Date();
  const today = todayIsoDate();
  const withinShift = params.policy ? isWithinShiftWindow(params.policy.shift, now) : true;
  const waitingHours = Math.max(
    0,
    Math.round((now.getTime() - new Date(params.createdAtIso).getTime()) / 3_600_000)
  );

  if (params.isCompleted) {
    return {
      dueDateIso: params.dueDateIso,
      status: 'completed',
      labelFa: 'تکمیل‌شده',
      waitingHours: 0,
      isEstimate: false,
      timezone: 'Asia/Tehran',
    };
  }

  if (!params.dueDateIso) {
    return {
      status: 'none',
      labelFa: waitingHours > 0 ? `${spanFa(waitingHours)} در انتظار` : 'بدون موعد',
      waitingHours,
      isEstimate: false,
      timezone: 'Asia/Tehran',
    };
  }

  const due = params.dueDateIso.slice(0, 10);
  const dueMs = new Date(`${due}T17:00:00+03:30`).getTime();
  const diffHours = Math.round((dueMs - now.getTime()) / 3_600_000);

  if (due < today || diffHours < 0) {
    // Respect Asia/Tehran shift policy: don't flag off-shift hours as business overdue if shift policy exists
    if (params.policy && !withinShift && !params.policy.canOverrideAfterHours) {
      return {
        dueDateIso: due,
        status: 'off_hours_paused',
        labelFa: 'خارج از ساعت کاری (SLA متوقف)',
        waitingHours,
        isEstimate: false,
        timezone: 'Asia/Tehran',
      };
    }
    const overdueHours = Math.max(1, Math.abs(diffHours));
    return {
      dueDateIso: due,
      status: 'overdue',
      labelFa: `${spanFa(overdueHours)} تأخیر`,
      overdueHours,
      waitingHours,
      isEstimate: false,
      timezone: 'Asia/Tehran',
    };
  }

  if (due === today) {
    return {
      dueDateIso: due,
      status: 'due_today',
      labelFa: diffHours > 0 ? `${toPersianDigits(diffHours)} ساعت باقی‌مانده (امروز)` : 'موعد امروز',
      remainingHours: Math.max(0, diffHours),
      waitingHours,
      isEstimate: false,
      timezone: 'Asia/Tehran',
    };
  }

  return {
    dueDateIso: due,
    status: 'on_track',
    labelFa: `${jalaliDateLabel(due)} (${spanFa(Math.max(1, diffHours))} مانده)`,
    remainingHours: Math.max(1, diffHours),
    waitingHours,
    isEstimate: false,
    timezone: 'Asia/Tehran',
  };
}

function scorePriority(params: {
  priority: WorkPriority;
  sla: SlaInfo;
  sensitive?: boolean;
  amountRial?: number;
  hasDiscrepancy?: boolean;
  assignedToMe?: boolean;
}): { score: number; reasonFa: string } {
  let score = PRIORITY_SCORE_BASE[params.priority];
  const reasons: string[] = [];

  if (params.priority === 'critical') reasons.push('اولویت بحرانی');
  else if (params.priority === 'high') reasons.push('اولویت بالا');

  if (params.sla.status === 'overdue') {
    score += 35;
    reasons.push('گذشته از موعد SLA');
  } else if (params.sla.status === 'due_today') {
    score += 18;
    reasons.push('سررسید امروز');
  }

  if (params.hasDiscrepancy) {
    score += 20;
    reasons.push('مغایرت یا اطمینان پایین داده');
  }
  if (params.sensitive) {
    score += 12;
    reasons.push('عملیات حساس');
  }
  if (typeof params.amountRial === 'number' && params.amountRial >= 50_000_000) {
    score += 15;
    reasons.push('اثر مالی بالا');
  }
  if (params.assignedToMe) {
    score += 8;
    reasons.push('مستقیماً به شما ارجاع شده');
  }

  return {
    score,
    reasonFa: reasons.length > 0 ? reasons.join(' · ') : 'وظیفه استاندارد در جریان عادی',
  };
}

export function upsertNotificationTx(
  db: DatabaseSync,
  params: {
    businessId: string;
    userId?: string | null;
    category: WorkNotification['category'];
    severity: WorkNotification['severity'];
    title: string;
    body: string;
    entityType?: string;
    entityId?: string;
    dedupeKey: string;
  }
): { id: string; created: boolean } {
  const rawDedupeKey = params.dedupeKey.slice(0, 180);
  const recipientPrefix = params.userId ? `user:${params.userId}:` : 'broadcast:';
  const scopedDedupeKey = `${recipientPrefix}${rawDedupeKey.slice(0, Math.max(1, 180 - recipientPrefix.length))}`;
  const existing = db
    .prepare('SELECT id FROM work_notifications WHERE business_id = ? AND dedupe_key = ?')
    .get(params.businessId, scopedDedupeKey) as { id: string } | undefined;
  if (existing) {
    return { id: existing.id, created: false };
  }
  // Preserve idempotency for notifications created before recipient-scoped keys existed.
  const legacyExisting = db
    .prepare('SELECT id FROM work_notifications WHERE business_id = ? AND dedupe_key = ? AND user_id IS ?')
    .get(params.businessId, rawDedupeKey, params.userId ?? null) as { id: string } | undefined;
  if (legacyExisting) {
    return { id: legacyExisting.id, created: false };
  }
  const id = `ntf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO work_notifications (
      id, business_id, user_id, category, severity, title, body,
      entity_type, entity_id, dedupe_key, is_read, created_at_iso
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    params.businessId,
    params.userId ?? null,
    params.category,
    params.severity,
    params.title.slice(0, 140),
    params.body.slice(0, 500),
    params.entityType ?? null,
    params.entityId ?? null,
    scopedDedupeKey,
    nowIso
  );
  return { id, created: true };
}

/** A stored list, read as the program wrote it; anything else reads as an empty one. */
function storedList<T>(raw: unknown, fits: (entry: T) => boolean): T[] {
  const list = safeJsonParse<unknown>(typeof raw === 'string' ? raw : '[]', []);
  return Array.isArray(list) ? (list as T[]).filter((entry) => entry !== null && typeof entry === 'object' && fits(entry)) : [];
}

const isTaskPersonRole = (role: unknown): role is TaskPersonRole => role === 'collaborator' || role === 'watcher';

function mapTaskRow(
  r: Record<string, unknown>,
  podsMap: Map<string, { id: string; nameFa: string; memberUserIds: string[] }>
): WorkTask {
  const podId = r.pod_id ? String(r.pod_id) : undefined;
  return {
    id: String(r.id),
    businessId: String(r.business_id),
    title: String(r.title),
    description: String(r.description ?? ''),
    creatorId: String(r.creator_id),
    creatorName: String(r.creator_name),
    assigneeId: r.assignee_id ? String(r.assignee_id) : undefined,
    assigneeName: r.assignee_name ? String(r.assignee_name) : undefined,
    givenById: String(r.given_by_id || r.creator_id),
    givenByName: String(r.given_by_id ? (r.given_by_name ?? '') : r.creator_name),
    podId,
    podName: podId ? podsMap.get(podId)?.nameFa : undefined,
    relatedEntityType: r.related_entity_type ? String(r.related_entity_type) : undefined,
    relatedEntityId: r.related_entity_id ? String(r.related_entity_id) : undefined,
    relatedDocLabel: r.related_doc_label ? String(r.related_doc_label) : undefined,
    scopeWarehouseId: r.scope_warehouse_id ? String(r.scope_warehouse_id) : undefined,
    priority: (VALID_PRIORITIES.has(String(r.priority) as WorkPriority)
      ? String(r.priority)
      : 'medium') as WorkPriority,
    sensitive: Number(r.sensitive) === 1,
    dueDateIso: r.due_date_iso ? String(r.due_date_iso) : undefined,
    slaDueIso: r.sla_due_iso ? String(r.sla_due_iso) : undefined,
    status: (VALID_TASK_STATUSES.has(String(r.status) as WorkTaskStatus)
      ? String(r.status)
      : 'open') as WorkTaskStatus,
    estimatedHours: typeof r.estimated_hours === 'number' ? r.estimated_hours : undefined,
    completedAtIso: r.completed_at_iso ? String(r.completed_at_iso) : undefined,
    dependencyIds: safeJsonParse<string[]>(r.dependency_ids_json as string, []),
    attachmentRefs: safeJsonParse<string[]>(r.attachment_refs_json as string, []),
    comments: safeJsonParse(r.comments_json as string, []),
    people: storedList<TaskPerson>(r.people_json, (p) => typeof p.userId === 'string' && isTaskPersonRole(p.role)),
    steps: storedList<TaskStep>(r.steps_json, (step) => typeof step.id === 'string' && typeof step.title === 'string'),
    history: safeJsonParse<HistoryEvent[]>(r.history_json as string, []),
    createdAtIso: String(r.created_at_iso),
    updatedAtIso: String(r.updated_at_iso),
  };
}

function isPayrollRelatedTask(task: WorkTask): boolean {
  return (
    task.relatedEntityType === 'payroll_run' ||
    isSensitiveHrEvent(`${task.title} ${task.description} ${task.relatedDocLabel ?? ''}`)
  );
}

function isFinanceOrAuditTask(task: WorkTask): boolean {
  if (
    task.relatedEntityType &&
    ['invoice', 'check', 'settlement', 'bank_statement', 'journal', 'expense', 'purchase_order', 'three_way_match'].includes(
      task.relatedEntityType
    )
  ) {
    return true;
  }
  return /فاکتور|حسابداری|سند|بانک|چک|تسویه|مغایرت|مالیات|بستانکار|بدهکار|invoice|ledger|bank|check/i.test(
    `${task.title} ${task.description} ${task.relatedDocLabel ?? ''}`
  );
}

export function canViewTask(
  task: WorkTask,
  actor: LifecycleActor,
  roleId: RoleId,
  policy: UserPolicy | null,
  memberPodIds?: ReadonlySet<string>
): boolean {
  if (task.businessId !== actor.businessId) return false;
  if (policy && !policy.active) return false;

  // 1. Sensitive & payroll checks run BEFORE creator/assignee shortcuts
  if (isPayrollRelatedTask(task) && !hasPayrollAccess(roleId, policy)) {
    return false;
  }
  if (task.sensitive && roleId !== 'admin' && roleId !== 'hr' && roleId !== 'accountant') {
    return false;
  }

  // 2. Strict fail-closed warehouse scope check (empty allowedWarehouseIds = ZERO warehouse tasks!)
  if (
    task.scopeWarehouseId &&
    roleId !== 'admin' &&
    roleId !== 'accountant'
  ) {
    const whScope = roleId === 'hr' || roleId === 'restricted' ? 'none' : 'explicit_only';
    const allowed = isWarehouseAllowedFailClosed(
      whScope,
      policy?.allowedWarehouseIds ?? [],
      task.scopeWarehouseId
    );
    if (!allowed) return false;
  }

  // 3. Admin/Owner sees all business tasks
  if (roleId === 'admin' || actor.role === 'owner') return true;

  // 4. Direct involvement (creator or assignee)
  if (task.creatorId === actor.userId || task.assigneeId === actor.userId) return true;

  // 4b. On the task as a collaborator or a watcher: the task itself, never more than the task
  if (task.people.some((p) => p.userId === actor.userId)) return true;

  // 5. Explicit Work Pod membership (never leak unassigned tasks globally!)
  if (task.podId && memberPodIds?.has(task.podId)) return true;

  // 6. Scoped departmental visibility (accountant ONLY finance/audit tasks, HR ONLY HR/payroll tasks)
  if (roleId === 'accountant' && isFinanceOrAuditTask(task)) return true;
  if (roleId === 'hr' && isPayrollRelatedTask(task)) return true;

  // Unassigned tasks outside actor's pod/department are NOT globally visible (BERIS 3.0 B2/B11)
  return false;
}

/**
 * How somebody stands to a task they may see. Overseeing comes from running the business or from
 * the task belonging to one's department; being put on a task, or seeing it in a group, is not it.
 */
export function taskStanding(task: WorkTask, actor: LifecycleActor, roleId: RoleId) {
  const on = task.people.find((p) => p.userId === actor.userId);
  return {
    mine: task.assigneeId === actor.userId,
    made: task.creatorId === actor.userId,
    oversees:
      roleId === 'admin' || (roleId === 'accountant' && isFinanceOrAuditTask(task)) || (roleId === 'hr' && isPayrollRelatedTask(task)),
    collaborates: on?.role === 'collaborator',
    watches: on?.role === 'watcher',
  };
}

/**
 * Whether this person may make this move on the task. The answers to a task (taking it, refusing it,
 * handing it back) are the receiver's own: nobody gives them for somebody else, whatever their role.
 */
export function canActOnTask(
  task: WorkTask,
  actor: LifecycleActor,
  roleId: RoleId,
  policy: UserPolicy | null,
  params: { nextStatus: WorkTaskStatus; reassigning?: boolean },
  memberPodIds?: ReadonlySet<string>
): boolean {
  if (!canViewTask(task, actor, roleId, policy, memberPodIds)) return false;
  const { mine, made, oversees } = taskStanding(task, actor, roleId);
  if (params.reassigning) return oversees || made || mine;
  switch (params.nextStatus) {
    case 'accepted':
      return mine || !task.assigneeId;
    case 'declined':
    case 'returned':
      return mine && task.givenById !== actor.userId;
    case 'cancelled':
      return oversees || made;
    case 'open':
      return mine || made || oversees || !task.assigneeId;
    default:
      return mine || oversees || !task.assigneeId;
  }
}

/** The moves this person is offered on the task as it stands. */
export function taskActionsFor(
  task: WorkTask,
  actor: LifecycleActor,
  roleId: RoleId,
  policy: UserPolicy | null,
  memberPodIds: ReadonlySet<string>
): WorkTaskStatus[] {
  return (TASK_TRANSITIONS[task.status] ?? []).filter((nextStatus) => canActOnTask(task, actor, roleId, policy, { nextStatus }, memberPodIds));
}

/** A task put on somebody else waits for their answer; the same state on one's own task is just "open". */
const taskStatusLabel = (task: WorkTask): string =>
  task.status === 'open' && task.assigneeId && task.assigneeId !== task.givenById ? 'منتظر پذیرش' : TASK_STATUS_LABEL_FA[task.status];

/** The records a task can be about and the program can answer for. */
const ABOUT_TYPES: ReadonlySet<string> = new Set(['party', 'invoice', 'product']);
const aboutRef = (type: string | undefined, id: string | undefined): RecordRef | null =>
  type && id && ABOUT_TYPES.has(type) ? { type: type as RecordRef['type'], id } : null;

/**
 * The tasks as this reader is given them. What a task is about is named only to somebody who may
 * see that record now, by the record's name now; anybody else is told that there is one, and
 * nothing of it. A name kept on the task is never shown for a record the program can ask about.
 */
export function forReader(db: DatabaseSync, auth: EffectivePermissionContext, tasks: WorkTask[]): WorkTask[] {
  const about = (t: WorkTask): boolean => t.relatedEntityType !== undefined && ABOUT_TYPES.has(t.relatedEntityType);
  if (!tasks.some(about)) return tasks;
  const refs = tasks.map((t) => aboutRef(t.relatedEntityType, t.relatedEntityId)).filter((ref): ref is RecordRef => ref !== null);
  const seen = seenRecords(db, auth, refs);
  return tasks.map((t) => {
    if (!about(t)) return t;
    const ref = aboutRef(t.relatedEntityType, t.relatedEntityId);
    const record = ref ? seen.get(conversationIdOfRecord(ref.type, ref.id)) : undefined;
    return record
      ? { ...t, relatedDocLabel: record.label }
      : { ...t, relatedEntityType: undefined, relatedEntityId: undefined, relatedDocLabel: undefined, relatedHidden: true as const };
  });
}

/** One person as the task rules see them. */
interface TaskViewer {
  actor: LifecycleActor;
  roleId: RoleId;
  policy: UserPolicy | null;
  memberPodIds: Set<string>;
}
type PodsMap = Map<string, { id: string; nameFa: string; memberUserIds: string[] }>;

function taskViewer(db: DatabaseSync, businessId: string, person: Colleague, podsMap: PodsMap): TaskViewer {
  const actor: LifecycleActor = { userId: person.userId, businessId, name: person.name, role: person.role as UserRole };
  const { roleId, policy } = getEffectiveRoleId(db, actor);
  return { actor, roleId, policy, memberPodIds: getActorMemberPodIds(podsMap, person.userId) };
}

const viewerSees = (task: WorkTask, viewer: TaskViewer): boolean =>
  canViewTask(task, viewer.actor, viewer.roleId, viewer.policy, viewer.memberPodIds);

/** The colleague a task is being handed to: somebody working here whom the giver has a tie to. */
function receiverOf(db: DatabaseSync, auth: EffectivePermissionContext, receiverId: string): Colleague {
  const known = db.prepare('SELECT id FROM users WHERE id = ? AND business_id = ?').get(receiverId, auth.businessId);
  if (!known) throw new HttpServiceError(400, 'مسئول انتخاب‌شده در این کسب‌وکار یافت نشد.');
  const person = workingColleague(db, auth.businessId, receiverId);
  if (!person) throw new HttpServiceError(400, 'این همکار دیگر این‌جا کار نمی‌کند.');
  if (!givingTie(db, auth, receiverId)) {
    throw new HttpServiceError(403, 'با این همکار در هیچ گروهی هم‌کار نیستید. وظیفه را به کسی از گروه خودتان بدهید یا از مدیر بخواهید.');
  }
  return person;
}

/** Nobody is handed a task they will not be able to open. */
function assertReceiverSees(db: DatabaseSync, task: WorkTask, person: Colleague, podsMap: PodsMap): void {
  if (!viewerSees(task, taskViewer(db, task.businessId, person, podsMap))) {
    throw new HttpServiceError(409, `${person.name} این وظیفه را نمی‌بیند. آن را به کسی بدهید که به این بخش دسترسی دارد.`);
  }
}

/**
 * The colleague being put on a task as a collaborator or a watcher: somebody working here whom the
 * adder may give work to, who is not its holder, and who will be able to open it once on it.
 */
export function taskPersonFor(
  db: DatabaseSync,
  auth: EffectivePermissionContext,
  by: LifecycleActor,
  task: WorkTask,
  userId: string,
  role: TaskPersonRole,
  podsMap: PodsMap
): TaskPerson {
  const known = db.prepare('SELECT id FROM users WHERE id = ? AND business_id = ?').get(userId, auth.businessId);
  if (!known) throw new HttpServiceError(400, 'این همکار در این کسب‌وکار یافت نشد.');
  const person = workingColleague(db, auth.businessId, userId);
  if (!person) throw new HttpServiceError(400, 'این همکار دیگر این‌جا کار نمی‌کند.');
  if (task.assigneeId === userId) throw new HttpServiceError(400, `${person.name} مسئول همین وظیفه است.`);
  if (!givingTie(db, auth, userId)) {
    throw new HttpServiceError(403, 'با این همکار در هیچ گروهی هم‌کار نیستید. کسی از گروه خودتان را بیفزایید یا از مدیر بخواهید.');
  }
  const entry: TaskPerson = { userId, name: person.name, role, addedById: by.userId, addedByName: by.name, addedAtIso: '' };
  const withThem = { ...task, people: [...task.people.filter((p) => p.userId !== userId), entry] };
  if (!viewerSees(withThem, taskViewer(db, task.businessId, person, podsMap))) {
    throw new HttpServiceError(409, `${person.name} این وظیفه را نمی‌بیند. کسی را بیفزایید که به این بخش دسترسی دارد.`);
  }
  return entry;
}

export const TASK_ROLE_FA: Record<TaskPersonRole, string> = { collaborator: 'همکار', watcher: 'پیگیر' };

/** Tells somebody they were put on a task. */
export const tellPutOnTask = (db: DatabaseSync, task: WorkTask, person: TaskPerson, by: LifecycleActor, podsMap: PodsMap): void =>
  tellAboutTask(db, task, person.userId, by, podsMap, {
    title: 'به وظیفه‌ای افزوده شدید',
    body: `${by.name} شما را ${TASK_ROLE_FA[person.role]} این وظیفه کرد: «${task.title.slice(0, 100)}»`,
  });

/** What a step is called: trimmed, at least two letters, at most two hundred. */
export function stepTitleOf(raw: unknown): string {
  const title = typeof raw === 'string' ? raw.trim().slice(0, 200) : '';
  if (title.length < 2) throw new HttpServiceError(400, 'نام گام حداقل باید ۲ حرف باشد.');
  return title;
}

export function newTaskStep(title: string, by: LifecycleActor, existing: readonly TaskStep[]): TaskStep {
  if (existing.length >= MAX_TASK_STEPS) throw new HttpServiceError(409, `هر وظیفه تا ${toPersianDigits(MAX_TASK_STEPS)} گام می‌گیرد.`);
  let id = '';
  do id = `stp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  while (existing.some((step) => step.id === id));
  return { id, title, done: false, addedById: by.userId, addedByName: by.name };
}

/**
 * Tells somebody about a task they may see. Nothing of a task goes to a person it is closed to, or
 * to the one who did the thing. `seenAs` is the task as that person last had it, for the one
 * message that says it was taken from them.
 */
export function tellAboutTask(
  db: DatabaseSync,
  task: WorkTask,
  userId: string | undefined,
  by: LifecycleActor,
  podsMap: PodsMap,
  message: { title: string; body: string; severity?: WorkNotification['severity']; seenAs?: WorkTask }
): void {
  if (!userId || userId === by.userId) return;
  const person = workingColleague(db, task.businessId, userId);
  if (!person || !viewerSees(message.seenAs ?? task, taskViewer(db, task.businessId, person, podsMap))) return;
  upsertNotificationTx(db, {
    businessId: task.businessId,
    userId,
    category: 'task',
    severity: message.severity ?? 'info',
    title: message.title,
    body: message.body,
    entityType: 'work_task',
    entityId: task.id,
    dedupeKey: `task:${task.id}:${task.history.length}:${userId}`,
  });
}

const tellGiven = (db: DatabaseSync, task: WorkTask, by: LifecycleActor, podsMap: PodsMap): void =>
  tellAboutTask(db, task, task.assigneeId, by, podsMap, {
    title: 'وظیفه جدید به شما ارجاع شد',
    body: `${by.name}: «${task.title.slice(0, 100)}»`,
    severity: task.priority === 'critical' ? 'critical' : task.priority === 'high' ? 'warning' : 'info',
  });

/** Refused when the caller acted on a task as it no longer is. Says who changed it. */
function assertTaskAsSeen(task: WorkTask, expectedUpdatedAtIso: string | undefined): void {
  if (expectedUpdatedAtIso === undefined || expectedUpdatedAtIso === task.updatedAtIso) return;
  const by = task.history[task.history.length - 1]?.actorName || 'همکار دیگری';
  throw new HttpServiceError(409, `${by} همین حالا این وظیفه را تغییر داد. آن را دوباره ببینید و بعد تغییر خود را ثبت کنید.`);
}

function getActorMemberPodIds(
  podsMap: Map<string, { id: string; nameFa: string; memberUserIds: string[] }>,
  userId: string
): Set<string> {
  const set = new Set<string>();
  for (const pod of podsMap.values()) {
    if (pod.memberUserIds.includes(userId)) set.add(pod.id);
  }
  return set;
}

export function listWorkTasks(
  db: DatabaseSync,
  actor: LifecycleActor,
  ctx?: InboxReadCtx
): WorkTask[] {
  const { roleId, policy } = ctx ?? getEffectiveRoleId(db, actor);
  const podsMap = ctx?.podsMap ?? getPodsMap(db, actor.businessId);
  const memberPodIds = getActorMemberPodIds(podsMap, actor.userId);
  // Visibility depends on JSON/text rules, so page through rows until 500 VISIBLE tasks are collected
  // (a LIMIT before the visibility filter hid visible tasks in busy businesses).
  const PAGE = 500;
  const visible: WorkTask[] = [];
  const stmt = db.prepare(
    'SELECT * FROM work_tasks WHERE business_id = ? ORDER BY updated_at_iso DESC, id DESC LIMIT ? OFFSET ?'
  );
  for (let offset = 0; visible.length < PAGE; offset += PAGE) {
    const rows = stmt.all(actor.businessId, PAGE, offset) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const t = mapTaskRow(r, podsMap);
      if (canViewTask(t, actor, roleId, policy, memberPodIds)) {
        visible.push(t);
        if (visible.length >= PAGE) break;
      }
    }
    if (rows.length < PAGE) break;
  }
  return forReader(db, ctx?.auth ?? getEffectiveRoleId(db, actor).auth, visible);
}

/** Those of these tasks the person may see: the rule of their task list, asked for the tasks named. */
export function visibleWorkTasks(db: DatabaseSync, actor: LifecycleActor, taskIds: readonly string[]): Map<string, WorkTask> {
  const seen = new Map<string, WorkTask>();
  if (taskIds.length === 0) return seen;
  const { roleId, policy, auth } = getEffectiveRoleId(db, actor);
  const podsMap = getPodsMap(db, actor.businessId);
  const memberPodIds = getActorMemberPodIds(podsMap, actor.userId);
  const one = db.prepare('SELECT * FROM work_tasks WHERE id = ? AND business_id = ?');
  for (const id of new Set(taskIds)) {
    const row = one.get(id, actor.businessId) as Record<string, unknown> | undefined;
    if (!row) continue;
    const task = mapTaskRow(row, podsMap);
    if (canViewTask(task, actor, roleId, policy, memberPodIds)) seen.set(id, task);
  }
  return new Map(forReader(db, auth, [...seen.values()]).map((task) => [task.id, task]));
}

/** Whether the person may see this task at all. */
export function isWorkTaskVisibleTo(db: DatabaseSync, actor: LifecycleActor, taskId: string): boolean {
  return visibleWorkTasks(db, actor, [taskId]).has(taskId);
}

/** One who handed the task on before the last giver: where it goes when it comes back twice. */
interface Giver {
  id: string;
  name: string;
}

const earlierGiversOf = (row: Record<string, unknown>): Giver[] =>
  safeJsonParse<Giver[]>(typeof row.earlier_givers_json === 'string' ? row.earlier_givers_json : '[]', []).filter(
    (g) => g && typeof g.id === 'string' && typeof g.name === 'string'
  );

/** The task, for somebody who may see it; the chain of people it passed through; and who is asking. */
export interface LoadedTask {
  task: WorkTask;
  earlier: Giver[];
  podsMap: PodsMap;
  memberPodIds: Set<string>;
}

export function loadTaskFor(db: DatabaseSync, actor: LifecycleActor, roleId: RoleId, policy: UserPolicy | null, taskId: string): LoadedTask {
  const row = db.prepare('SELECT * FROM work_tasks WHERE id = ? AND business_id = ?').get(taskId, actor.businessId) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new HttpServiceError(404, 'وظیفه یافت نشد.');
  const podsMap = getPodsMap(db, actor.businessId);
  const task = mapTaskRow(row, podsMap);
  const memberPodIds = getActorMemberPodIds(podsMap, actor.userId);
  if (!canViewTask(task, actor, roleId, policy, memberPodIds)) {
    throw new HttpServiceError(403, 'دسترسی به این وظیفه خارج از محدوده مجاز شماست.');
  }
  return { task, earlier: earlierGiversOf(row), podsMap, memberPodIds };
}

/** What a change leaves on the task. A field left out stays as it is; `null` empties it. */
interface TaskPatch {
  status?: WorkTaskStatus;
  assignee?: Giver | null;
  givenBy?: Giver;
  earlier?: Giver[];
  title?: string;
  description?: string;
  priority?: WorkPriority;
  dueDateIso?: string | null;
  /** A person with no time of adding, or a ticked step with no time of ticking, gets the time of this change. */
  people?: TaskPerson[];
  steps?: TaskStep[];
}

/**
 * Writes one change with its line of history. The time always moves on, so a stale caller is always
 * told. Whoever ends up holding the task is no longer among its collaborators and watchers.
 */
export function writeTaskChange(
  db: DatabaseSync,
  loaded: Pick<LoadedTask, 'task' | 'earlier' | 'podsMap'>,
  patch: TaskPatch,
  event: Omit<HistoryEvent, 'atIso'>
): WorkTask {
  const { task } = loaded;
  const nowIso = new Date(Math.max(Date.now(), Date.parse(task.updatedAtIso) + 1 || 0)).toISOString();
  const status = patch.status ?? task.status;
  const assignee = patch.assignee === undefined ? (task.assigneeId ? { id: task.assigneeId, name: task.assigneeName ?? '' } : null) : patch.assignee;
  const givenBy = patch.givenBy ?? { id: task.givenById, name: task.givenByName };
  const due = patch.dueDateIso === undefined ? (task.dueDateIso ?? null) : patch.dueDateIso;
  const people = (patch.people ?? task.people)
    .filter((p) => p.userId !== assignee?.id)
    .map((p) => (p.addedAtIso ? p : { ...p, addedAtIso: nowIso }));
  const steps = (patch.steps ?? task.steps).map((step) => (step.done && !step.doneAtIso ? { ...step, doneAtIso: nowIso } : step));
  db.prepare(
    `UPDATE work_tasks
     SET status = ?, assignee_id = ?, assignee_name = ?, given_by_id = ?, given_by_name = ?, earlier_givers_json = ?,
         title = ?, description = ?, priority = ?, due_date_iso = ?, sla_due_iso = ?, people_json = ?, steps_json = ?,
         completed_at_iso = ?, history_json = ?, updated_at_iso = ?
     WHERE id = ? AND business_id = ?`
  ).run(
    status,
    assignee?.id ?? null,
    assignee?.name ?? null,
    givenBy.id,
    givenBy.name,
    JSON.stringify(patch.earlier ?? loaded.earlier),
    patch.title ?? task.title,
    patch.description ?? task.description,
    patch.priority ?? task.priority,
    due,
    due,
    JSON.stringify(people),
    JSON.stringify(steps),
    status === 'completed' ? nowIso : (task.completedAtIso ?? null),
    JSON.stringify([...task.history, { atIso: nowIso, ...event }]),
    nowIso,
    task.id,
    task.businessId
  );
  const row = db.prepare('SELECT * FROM work_tasks WHERE id = ? AND business_id = ?').get(task.id, task.businessId) as Record<string, unknown>;
  return mapTaskRow(row, loaded.podsMap);
}

/**
 * Where a task goes when the one holding it lets go of it: to whoever gave it to them, if that
 * person still works here and still sees the task; failing that, further back along the people it
 * passed through. With nobody left it stays with no one on it, open for whoever may take it.
 */
function whereItGoesBack(
  db: DatabaseSync,
  loaded: Pick<LoadedTask, 'task' | 'earlier' | 'podsMap'>,
  leavingUserId: string
): { person: Colleague; givenBy: Giver; earlier: Giver[] } | null {
  const { task, earlier, podsMap } = loaded;
  const chain: Giver[] = [...earlier, { id: task.givenById, name: task.givenByName }];
  for (let at = chain.length - 1; at >= 0; at -= 1) {
    if (chain[at].id === leavingUserId) continue;
    const person = workingColleague(db, task.businessId, chain[at].id);
    if (!person) continue;
    if (!viewerSees({ ...task, assigneeId: person.userId }, taskViewer(db, task.businessId, person, podsMap))) continue;
    // Whoever gave it to this person is their giver again; at the root they answer to nobody.
    const before = chain.slice(0, at);
    return { person, givenBy: before.length > 0 ? before[before.length - 1] : { id: person.userId, name: person.name }, earlier: before.slice(0, -1) };
  }
  return null;
}

export function auditTask(db: DatabaseSync, actor: LifecycleActor, task: WorkTask, action: string, summary: string, before: unknown, after: unknown): void {
  insertAuditLogRow(db, {
    businessId: actor.businessId,
    userId: actor.userId,
    userName: actor.name,
    userRole: actor.role,
    action,
    targetType: 'work_task',
    targetId: task.id,
    summary,
    beforeJson: JSON.stringify(before),
    afterJson: JSON.stringify(after),
  });
}

export function createWorkTaskTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  input: {
    title: string;
    description?: string;
    assigneeId?: string;
    podId?: string;
    relatedEntityType?: string;
    relatedEntityId?: string;
    relatedDocLabel?: string;
    scopeWarehouseId?: string;
    priority?: WorkPriority;
    sensitive?: boolean;
    dueDateIso?: string;
    estimatedHours?: number;
    /** Collaborators and watchers named with the task, under the rules of adding one later. */
    people?: Array<{ userId: string; role: TaskPersonRole }>;
    /** The steps of the work, in order. */
    steps?: string[];
  }
): { task: WorkTask } {
  return runInTransaction(db, () => {
    const title = String(input.title || '').trim();
    if (title.length < 2) {
      throw new HttpServiceError(400, 'عنوان وظیفه حداقل باید ۲ کاراکتر باشد.');
    }

    const { roleId, policy, auth } = getEffectiveRoleId(db, actor);
    if (policy && !policy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }

    // What the task is about. A record the program knows is checked against its maker's own rights
    // and named by the program when it is read; anything else keeps the words its maker typed.
    const relatedType = input.relatedEntityType ? String(input.relatedEntityType).trim().slice(0, 60) : '';
    const relatedId = input.relatedEntityId ? String(input.relatedEntityId).trim().slice(0, 100) : '';
    const known = ABOUT_TYPES.has(relatedType);
    if (known) {
      const ref = aboutRef(relatedType, relatedId);
      if (!ref || !seenRecord(db, auth, ref)) throw new HttpServiceError(404, 'سندی که وظیفه درباره‌اش است پیدا نشد.');
    }
    const typedLabel = !known && input.relatedDocLabel ? String(input.relatedDocLabel).trim().slice(0, 140) : '';

    const isPayrollTask =
      relatedType === 'payroll_run' || isSensitiveHrEvent(`${title} ${input.description ?? ''} ${typedLabel}`);
    if (isPayrollTask && !hasPayrollAccess(roleId, policy)) {
      throw new HttpServiceError(403, 'مجوز ایجاد وظیفه مرتبط با حقوق و دستمزد را ندارید.');
    }

    const scopeWarehouseId = input.scopeWarehouseId ? String(input.scopeWarehouseId).trim() : undefined;
    if (
      scopeWarehouseId &&
      !isPrivilegedRole(roleId)
    ) {
      const whScope = roleId === 'hr' || roleId === 'restricted' ? 'none' : 'explicit_only';
      if (!isWarehouseAllowedFailClosed(whScope, policy?.allowedWarehouseIds ?? [], scopeWarehouseId)) {
        throw new HttpServiceError(403, 'ایجاد وظیفه برای انبار خارج از محدوده مجاز نیست.');
      }
    }

    // A task is put in a group only by somebody who writes there: its members will all see it.
    let podId: string | undefined;
    const askedPod = input.podId ? String(input.podId).trim() : '';
    if (askedPod) {
      const access = spaceAccessFor(db, auth, askedPod);
      if (!access.found) throw new HttpServiceError(404, 'گروه پیدا نشد.');
      if (access.archived) throw new HttpServiceError(403, 'این گروه بسته شده است و وظیفه تازه نمی‌گیرد.');
      if (!access.mayPost && !access.mayManage) {
        throw new HttpServiceError(403, 'در این گروه فقط می‌خوانید. وظیفه را در گروهی بگذارید که در آن می‌نویسید.');
      }
      podId = askedPod;
    }

    const receiver = input.assigneeId && String(input.assigneeId).trim() ? receiverOf(db, auth, String(input.assigneeId).trim()) : null;

    if (input.steps !== undefined && !Array.isArray(input.steps)) throw new HttpServiceError(400, 'گام‌های وظیفه باید یک فهرست باشد.');
    const steps: TaskStep[] = [];
    for (const raw of input.steps ?? []) steps.push(newTaskStep(stepTitleOf(raw), actor, steps));
    if (input.people !== undefined && !Array.isArray(input.people)) throw new HttpServiceError(400, 'همکاران و پیگیران وظیفه باید یک فهرست باشد.');

    const podsMap = getPodsMap(db, actor.businessId);
    const priority: WorkPriority =
      input.priority && VALID_PRIORITIES.has(input.priority) ? input.priority : 'medium';
    const dueDateIso = sanitizeIsoDate(input.dueDateIso);
    const nowIso = new Date().toISOString();
    const id = `tsk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const history: HistoryEvent[] = [
      {
        atIso: nowIso,
        actorId: actor.userId,
        actorName: actor.name,
        action: 'ایجاد وظیفه',
        toState: 'open',
      },
    ];

    db.prepare(
      `INSERT INTO work_tasks (
        id, business_id, title, description, creator_id, creator_name,
        assignee_id, assignee_name, given_by_id, given_by_name, earlier_givers_json,
        pod_id, related_entity_type, related_entity_id,
        related_doc_label, scope_warehouse_id, priority, sensitive, due_date_iso,
        sla_due_iso, status, estimated_hours, completed_at_iso, dependency_ids_json,
        attachment_refs_json, comments_json, steps_json, history_json, created_at_iso, updated_at_iso
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, NULL, '[]', '[]', '[]', ?, ?, ?, ?)`
    ).run(
      id,
      actor.businessId,
      title.slice(0, 140),
      String(input.description ?? '').trim().slice(0, 1500),
      actor.userId,
      actor.name,
      receiver?.userId ?? null,
      receiver?.name ?? null,
      actor.userId,
      actor.name,
      podId ?? null,
      relatedType || null,
      relatedId || null,
      typedLabel || null,
      scopeWarehouseId ?? null,
      priority,
      input.sensitive ? 1 : 0,
      dueDateIso ?? null,
      dueDateIso ?? null,
      typeof input.estimatedHours === 'number' && Number.isFinite(input.estimatedHours) && input.estimatedHours >= 0
        ? input.estimatedHours
        : null,
      JSON.stringify(steps),
      JSON.stringify(history),
      nowIso,
      nowIso
    );

    const row = db
      .prepare('SELECT * FROM work_tasks WHERE id = ? AND business_id = ?')
      .get(id, actor.businessId) as Record<string, unknown>;
    const task = mapTaskRow(row, podsMap);
    if (receiver) {
      assertReceiverSees(db, task, receiver, podsMap);
      tellGiven(db, task, actor, podsMap);
    }
    for (const named of input.people ?? []) {
      if (!isTaskPersonRole(named?.role)) throw new HttpServiceError(400, 'جایگاه هر نفر روی وظیفه «همکار» یا «پیگیر» است.');
      const person = { ...taskPersonFor(db, auth, actor, task, String(named.userId ?? '').trim(), named.role, podsMap), addedAtIso: nowIso };
      task.people = [...task.people.filter((p) => p.userId !== person.userId), person];
    }
    if (task.people.length > 0) {
      db.prepare('UPDATE work_tasks SET people_json = ? WHERE id = ? AND business_id = ?').run(JSON.stringify(task.people), id, actor.businessId);
      for (const person of task.people) tellPutOnTask(db, task, person, actor, podsMap);
    }

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ایجاد وظیفه',
      targetType: 'work_task',
      targetId: id,
      summary: `وظیفه «${title}»${receiver ? ` برای ${receiver.name}` : ''} ایجاد شد`,
    });

    return { task: forReader(db, auth, [task])[0] };
  });
}

/** Hands the task to another person under the giving rules. It lands before them to answer. */
function giveLoadedTask(
  db: DatabaseSync,
  actor: LifecycleActor,
  who: { roleId: RoleId; policy: UserPolicy | null; auth: EffectivePermissionContext },
  loaded: LoadedTask,
  params: { assigneeId: string; note?: string; expectedUpdatedAtIso?: string }
): WorkTask {
  const { task, earlier, podsMap, memberPodIds } = loaded;
  if (isOver(task.status)) throw new HttpServiceError(409, 'وظیفه تمام‌شده یا لغوشده به کسی سپرده نمی‌شود.');
  if (!canActOnTask(task, actor, who.roleId, who.policy, { nextStatus: 'open', reassigning: true }, memberPodIds)) {
    throw new HttpServiceError(403, 'سپردن این وظیفه با سازنده، مسئول فعلی یا مدیر است.');
  }
  assertTaskAsSeen(task, params.expectedUpdatedAtIso);
  const receiverId = String(params.assigneeId ?? '').trim();
  if (!receiverId) throw new HttpServiceError(400, 'همکاری که وظیفه به او سپرده می‌شود را انتخاب کنید.');
  if (receiverId === task.assigneeId) throw new HttpServiceError(400, 'این وظیفه همین حالا با همین همکار است.');
  const receiver = receiverOf(db, who.auth, receiverId);
  assertReceiverSees(db, { ...task, assigneeId: receiver.userId }, receiver, podsMap);

  // Handing on one's own task keeps the way back to whoever gave it; anybody else starts the way afresh.
  const holding = task.assigneeId === actor.userId;
  const nextEarlier = !holding ? [] : task.givenById === actor.userId ? earlier : [...earlier, { id: task.givenById, name: task.givenByName }];
  const note = params.note ? String(params.note).trim().slice(0, 400) : '';
  const given = writeTaskChange(
    db,
    loaded,
    {
      status: 'open',
      assignee: { id: receiver.userId, name: receiver.name },
      givenBy: { id: actor.userId, name: actor.name },
      earlier: nextEarlier,
    },
    {
      actorId: actor.userId,
      actorName: actor.name,
      action: `سپرد به ${receiver.name}`,
      fromState: task.status,
      toState: 'open',
      reason: note || undefined,
    }
  );
  tellGiven(db, given, actor, podsMap);
  if (task.assigneeId !== receiver.userId) {
    tellAboutTask(db, given, task.assigneeId, actor, podsMap, {
      title: `${actor.name} وظیفه را به ${receiver.name} سپرد`,
      body: `«${task.title.slice(0, 100)}»`,
      seenAs: task,
    });
  }
  auditTask(
    db,
    actor,
    task,
    'سپردن وظیفه',
    `وظیفه «${task.title}» به ${receiver.name} سپرده شد${note ? ` (${note})` : ''}`,
    { status: task.status, assigneeId: task.assigneeId },
    { status: 'open', assigneeId: receiver.userId }
  );
  return given;
}

export function giveWorkTaskTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { taskId: string; assigneeId: string; note?: string; expectedUpdatedAtIso?: string }
): { task: WorkTask } {
  return runInTransaction(db, () => {
    const who = getEffectiveRoleId(db, actor);
    if (who.policy && !who.policy.active) throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    const loaded = loadTaskFor(db, actor, who.roleId, who.policy, params.taskId);
    return { task: forReader(db, who.auth, [giveLoadedTask(db, actor, who, loaded, params)])[0] };
  });
}

export function transitionWorkTaskStatusTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    taskId: string;
    nextStatus: WorkTaskStatus;
    reason?: string;
    assigneeId?: string;
    dueDateIso?: string;
    /** What the caller last saw of the task. Given, a change made meanwhile refuses this one. */
    expectedUpdatedAtIso?: string;
  }
): { task: WorkTask } {
  return runInTransaction(db, () => {
    const who = getEffectiveRoleId(db, actor);
    const { roleId, policy, auth } = who;
    if (policy && !policy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }

    const loaded = loadTaskFor(db, actor, roleId, policy, params.taskId);
    const { task, podsMap, memberPodIds } = loaded;

    // Naming a new person here is handing the task on: the same rules, the same result.
    if (params.assigneeId && params.assigneeId !== task.assigneeId) {
      const given = giveLoadedTask(db, actor, who, loaded, {
        assigneeId: params.assigneeId,
        note: params.reason,
        expectedUpdatedAtIso: params.expectedUpdatedAtIso,
      });
      return { task: forReader(db, auth, [given])[0] };
    }

    const nextStatus = params.nextStatus;
    if (!canActOnTask(task, actor, roleId, policy, { nextStatus }, memberPodIds)) {
      throw new HttpServiceError(403, 'شما مجوز انجام این تغییر روی این وظیفه را ندارید.');
    }

    if (!VALID_TASK_STATUSES.has(nextStatus)) {
      throw new HttpServiceError(400, 'وضعیت درخواستی معتبر نیست.');
    }
    assertTaskAsSeen(task, params.expectedUpdatedAtIso);

    if (nextStatus !== task.status) {
      const allowedNext = TASK_TRANSITIONS[task.status] ?? [];
      if (!allowedNext.includes(nextStatus)) {
        throw new HttpServiceError(
          400,
          `تغییر وضعیت وظیفه از «${TASK_STATUS_LABEL_FA[task.status]}» به «${TASK_STATUS_LABEL_FA[nextStatus]}» مجاز نیست.`
        );
      }
    }

    const openSteps = task.steps.filter((step) => !step.done).length;
    if (nextStatus === 'completed' && task.status !== 'completed' && openSteps > 0) {
      throw new HttpServiceError(
        409,
        `${toPersianDigits(openSteps)} گام از این وظیفه هنوز انجام نشده است. گام‌ها را انجام‌شده بزنید یا بردارید و بعد وظیفه را تمام کنید.`
      );
    }

    const reason = params.reason ? String(params.reason).trim().slice(0, 400) : '';
    if (nextStatus === 'cancelled' && reason.length < 2) {
      throw new HttpServiceError(400, 'برای لغو وظیفه، ثبت دلیل الزامی است.');
    }
    if (nextStatus === 'blocked' && reason.length < 2) {
      throw new HttpServiceError(400, 'برای ثبت وضعیت مسدود، توضیح مانع الزامی است.');
    }
    if (nextStatus === 'declined' && reason.length < 2) {
      throw new HttpServiceError(400, 'بنویسید چرا این وظیفه را نمی‌پذیرید تا دهنده‌اش بداند.');
    }
    if (nextStatus === 'returned' && reason.length < 2) {
      throw new HttpServiceError(400, 'بنویسید چرا وظیفه را برمی‌گردانید تا دهنده‌اش بداند.');
    }

    const patch: TaskPatch = { status: nextStatus };
    if (params.dueDateIso !== undefined) patch.dueDateIso = sanitizeIsoDate(params.dueDateIso) ?? null;
    let action = nextStatus !== task.status ? `تغییر وضعیت به ${TASK_STATUS_LABEL_FA[nextStatus]}` : 'به‌روزرسانی وظیفه';
    const givingBack = nextStatus !== task.status && (nextStatus === 'declined' || nextStatus === 'returned');
    const taking = !task.assigneeId && (nextStatus === 'accepted' || nextStatus === 'in_progress');

    if (givingBack) {
      // It goes back to whoever gave it. With nobody to take it back, it stays open with no one on it.
      const back = whereItGoesBack(db, loaded, actor.userId);
      action = nextStatus === 'declined' ? 'نپذیرفت' : 'برگرداند';
      if (back) {
        patch.assignee = { id: back.person.userId, name: back.person.name };
        patch.givenBy = back.givenBy;
        patch.earlier = back.earlier;
      } else {
        patch.status = 'open';
        patch.assignee = null;
        patch.givenBy = { id: task.creatorId, name: task.creatorName };
        patch.earlier = [];
      }
    } else if (taking) {
      patch.assignee = { id: actor.userId, name: actor.name };
      action = 'برداشت';
    }

    const updated = writeTaskChange(db, loaded, patch, {
      actorId: actor.userId,
      actorName: actor.name,
      action,
      fromState: task.status,
      toState: patch.status,
      reason: reason || undefined,
    });

    const named = `«${task.title.slice(0, 100)}»`;
    if (givingBack) {
      tellAboutTask(db, updated, updated.assigneeId, actor, podsMap, {
        title: `${actor.name} وظیفه را ${nextStatus === 'declined' ? 'نپذیرفت' : 'برگرداند'}`,
        body: `${named}: ${reason}`,
        severity: 'warning',
      });
    } else if (nextStatus === 'completed' && task.status !== 'completed') {
      for (const userId of new Set([task.givenById, task.creatorId, ...task.people.map((p) => p.userId)])) {
        tellAboutTask(db, updated, userId, actor, podsMap, { title: `${actor.name} وظیفه را انجام داد`, body: named });
      }
    } else if (nextStatus === 'cancelled' && task.status !== 'cancelled') {
      for (const userId of new Set([task.assigneeId, ...task.people.map((p) => p.userId)])) {
        tellAboutTask(db, updated, userId, actor, podsMap, {
          title: `${actor.name} وظیفه را لغو کرد`,
          body: `${named}: ${reason}`,
          severity: 'warning',
        });
      }
    }

    auditTask(
      db,
      actor,
      task,
      'تغییر وضعیت وظیفه',
      `وظیفه «${task.title}»: ${TASK_STATUS_LABEL_FA[task.status]} ← ${TASK_STATUS_LABEL_FA[updated.status]}${reason ? ` (${reason})` : ''}`,
      { status: task.status, assigneeId: task.assigneeId },
      { status: updated.status, assigneeId: updated.assigneeId, reason }
    );

    return { task: forReader(db, auth, [updated])[0] };
  });
}

/** What a task says is changed by its maker or by whoever runs the business. */
export const mayEditTaskWords = (task: WorkTask, actor: LifecycleActor, auth: EffectivePermissionContext): boolean =>
  task.creatorId === actor.userId || (auth.active && auth.permissions.includes('system.org.manage'));

const FA_AND = ' و ';
/** «عنوان، شرح و موعد» */
const listFa = (parts: string[]): string =>
  parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join('، ')}${FA_AND}${parts[parts.length - 1]}`;

/**
 * Changes what a task says: its title, description, priority and due date. For its maker and for
 * whoever runs the business. The caller says what they last saw, so that two people changing the
 * same task do not silently overwrite each other.
 */
export function updateWorkTaskTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    taskId: string;
    title?: string;
    description?: string;
    priority?: WorkPriority;
    dueDateIso?: string | null;
    expectedUpdatedAtIso?: string;
  }
): { task: WorkTask } {
  return runInTransaction(db, () => {
    const { roleId, policy, auth } = getEffectiveRoleId(db, actor);
    if (policy && !policy.active) throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    const loaded = loadTaskFor(db, actor, roleId, policy, params.taskId);
    const { task, podsMap } = loaded;
    if (!mayEditTaskWords(task, actor, auth)) {
      throw new HttpServiceError(403, 'نوشته وظیفه را سازنده آن یا مدیر کسب‌وکار تغییر می‌دهد.');
    }
    if (isOver(task.status)) throw new HttpServiceError(409, 'وظیفه تمام‌شده یا لغوشده تغییر نمی‌کند.');
    assertTaskAsSeen(task, params.expectedUpdatedAtIso ?? '');

    const patch: TaskPatch = {};
    const changed: string[] = [];
    if (params.title !== undefined) {
      const title = String(params.title).trim().slice(0, 140);
      if (title.length < 2) throw new HttpServiceError(400, 'عنوان وظیفه حداقل باید ۲ کاراکتر باشد.');
      if (title !== task.title) {
        patch.title = title;
        changed.push('عنوان');
      }
    }
    if (params.description !== undefined) {
      const description = String(params.description).trim().slice(0, 1500);
      if (description !== task.description) {
        patch.description = description;
        changed.push('شرح');
      }
    }
    if (params.priority !== undefined) {
      if (!VALID_PRIORITIES.has(params.priority)) throw new HttpServiceError(400, 'اولویت انتخاب‌شده درست نیست.');
      if (params.priority !== task.priority) {
        patch.priority = params.priority;
        changed.push('اولویت');
      }
    }
    if (params.dueDateIso !== undefined) {
      const due = params.dueDateIso === null || params.dueDateIso === '' ? null : (sanitizeIsoDate(params.dueDateIso) ?? undefined);
      if (due === undefined) throw new HttpServiceError(400, 'تاریخ موعد درست نیست.');
      if (due !== (task.dueDateIso ?? null)) {
        patch.dueDateIso = due;
        changed.push('موعد');
      }
    }
    if (changed.length === 0) return { task: forReader(db, auth, [task])[0] };

    // New words must not turn the task into one its maker could not have made, or its holder cannot open.
    const next: WorkTask = { ...task, title: patch.title ?? task.title, description: patch.description ?? task.description };
    if (isPayrollRelatedTask(next) && !hasPayrollAccess(roleId, policy)) {
      throw new HttpServiceError(403, 'مجوز ایجاد وظیفه مرتبط با حقوق و دستمزد را ندارید.');
    }
    const holder = task.assigneeId ? workingColleague(db, task.businessId, task.assigneeId) : null;
    if (holder) assertReceiverSees(db, next, holder, podsMap);

    const updated = writeTaskChange(db, loaded, patch, {
      actorId: actor.userId,
      actorName: actor.name,
      action: `تغییر ${listFa(changed)}`,
      fromState: task.status,
      toState: task.status,
    });
    tellAboutTask(db, updated, task.assigneeId, actor, podsMap, {
      title: `${actor.name} وظیفه را تغییر داد`,
      body: `«${updated.title.slice(0, 100)}»: ${listFa(changed)}`,
    });
    auditTask(
      db,
      actor,
      task,
      'تغییر وظیفه',
      `وظیفه «${updated.title}»: تغییر ${listFa(changed)}`,
      { title: task.title, priority: task.priority, dueDateIso: task.dueDateIso },
      { title: updated.title, priority: updated.priority, dueDateIso: updated.dueDateIso }
    );
    return { task: forReader(db, auth, [updated])[0] };
  });
}

/**
 * When an account is turned off, what the person was doing does not stay with somebody who will
 * not come back: each unfinished task goes back to whoever gave it, and a task with nobody to go
 * back to stays open with no one on it. Runs inside the change that turns the account off.
 */
export function handBackTasksOf(db: DatabaseSync, actor: LifecycleActor, person: { id: string; name: string }): number {
  const unfinished = "business_id = ? AND status NOT IN ('completed', 'cancelled')";
  const rows = db.prepare(`SELECT * FROM work_tasks WHERE ${unfinished} AND assignee_id = ?`).all(actor.businessId, person.id) as Array<
    Record<string, unknown>
  >;
  const podsMap = getPodsMap(db, actor.businessId);
  const reason = `حساب ${person.name} خاموش شد`;
  // Nor do they stay among the collaborators and watchers of work that is still going on.
  const onRows = db.prepare(`SELECT * FROM work_tasks WHERE ${unfinished} AND instr(people_json, ?) > 0`).all(actor.businessId, person.id) as Array<
    Record<string, unknown>
  >;
  for (const row of onRows) {
    const task = mapTaskRow(row, podsMap);
    if (!task.people.some((p) => p.userId === person.id)) continue;
    writeTaskChange(
      db,
      { task, earlier: earlierGiversOf(row), podsMap },
      { people: task.people.filter((p) => p.userId !== person.id) },
      { actorId: actor.userId, actorName: actor.name, action: `${person.name} را از وظیفه برداشت`, fromState: task.status, toState: task.status, reason }
    );
  }
  for (const row of rows) {
    const task = mapTaskRow(row, podsMap);
    const loaded = { task, earlier: earlierGiversOf(row), podsMap };
    const back = whereItGoesBack(db, loaded, person.id);
    const updated = writeTaskChange(
      db,
      loaded,
      back
        ? { status: 'returned', assignee: { id: back.person.userId, name: back.person.name }, givenBy: back.givenBy, earlier: back.earlier }
        : { status: 'open', assignee: null, givenBy: { id: task.creatorId, name: task.creatorName }, earlier: [] },
      {
        actorId: actor.userId,
        actorName: actor.name,
        action: back ? 'برگشت' : 'بی‌مسئول ماند',
        fromState: task.status,
        toState: back ? 'returned' : 'open',
        reason,
      }
    );
    if (back) {
      tellAboutTask(db, updated, back.person.userId, actor, podsMap, {
        title: 'وظیفه به شما برگشت',
        body: `«${task.title.slice(0, 100)}»: ${reason}`,
        severity: 'warning',
      });
    }
  }
  return rows.length;
}

/** What the new-task sheet is told: who this person may hand a task to, and the groups they may put one in. */
export function taskSetup(db: DatabaseSync, actor: LifecycleActor): TaskSetup {
  const { auth } = getEffectiveRoleId(db, actor);
  if (!auth.active) return { people: [], groups: [] };
  return {
    people: taskReceivers(db, auth),
    groups: readableSpaces(db, auth)
      .filter((space) => space.mayPost)
      .map((space) => ({ id: space.id, name: spaceNameOf(db, auth.businessId, space.id) })),
  };
}

function mapHandoffRow(
  r: Record<string, unknown>,
  podsMap: Map<string, { id: string; nameFa: string; memberUserIds: string[] }>,
  usersMap: Map<string, { id: string; name: string; role: UserRole }>
): EnhancedPodHandoff {
  const podId = String(r.pod_id);
  const stage = String(r.stage) as LifecycleStage;
  const rawActionState = String(r.action_state || '');
  const fallbackActionState: HandoffActionState =
    stage === 'posted'
      ? 'completed'
      : stage === 'approved'
        ? 'accepted'
        : stage === 'disputed'
          ? 'rejected'
          : 'sent';
  const actionState = (
    ['draft', 'sent', 'received', 'accepted', 'in_progress', 'completed', 'rejected', 'reassigned', 'returned', 'cancelled'].includes(rawActionState)
      ? rawActionState
      : fallbackActionState
  ) as HandoffActionState;
  const createdById = String(r.created_by_user_id);
  const assignedToId = r.assigned_to_user_id ? String(r.assigned_to_user_id) : undefined;
  return {
    id: String(r.id),
    podId,
    podName: podsMap.get(podId)?.nameFa ?? podId,
    kind: String(r.kind) as PodHandoffItem['kind'],
    titleFa: String(r.title_fa),
    stage,
    actionState,
    createdByUserId: createdById,
    creatorName: usersMap.get(createdById)?.name ?? createdById,
    assignedToUserId: assignedToId,
    assigneeName: assignedToId ? usersMap.get(assignedToId)?.name ?? assignedToId : undefined,
    amountRial: typeof r.amount_rial === 'number' ? r.amount_rial : undefined,
    trace: safeJsonParse<DocumentSourceTrace>(r.trace_json as string, {
      sourceType: 'pod_handoff',
      sourceId: String(r.id),
      extractedAtJalali: String(r.created_at_jalali || ''),
    }),
    lowConfidenceFields: safeJsonParse<string[]>(r.low_confidence_fields_json as string, []),
    createdAtJalali: String(r.created_at_jalali),
    updatedAtJalali: String(r.updated_at_jalali),
    priority: (VALID_PRIORITIES.has(String(r.priority) as WorkPriority)
      ? String(r.priority)
      : 'medium') as WorkPriority,
    dueDateIso: r.due_date_iso ? String(r.due_date_iso) : undefined,
    reasonText: r.reason_text ? String(r.reason_text) : undefined,
    contextNote: r.context_note ? String(r.context_note) : undefined,
    relatedTaskId: r.related_task_id ? String(r.related_task_id) : undefined,
    relatedEntityType: r.related_entity_type ? String(r.related_entity_type) : undefined,
    relatedEntityId: r.related_entity_id ? String(r.related_entity_id) : undefined,
    history: safeJsonParse<HistoryEvent[]>(r.status_history_json as string, []),
    acceptedAtIso: r.accepted_at_iso ? String(r.accepted_at_iso) : undefined,
    completedAtIso: r.completed_at_iso ? String(r.completed_at_iso) : undefined,
    createdAtIso: String(r.created_at),
    updatedAtIso: String(r.updated_at),
  };
}

function canAccessHandoff(
  item: EnhancedPodHandoff,
  actor: LifecycleActor,
  roleId: RoleId,
  podsMap: Map<string, { id: string; nameFa: string; memberUserIds: string[] }>
): boolean {
  if (roleId === 'admin' || actor.role === 'owner') return true;
  if (item.createdByUserId === actor.userId || item.assignedToUserId === actor.userId) return true;
  const pod = podsMap.get(item.podId);
  return Boolean(pod?.memberUserIds.includes(actor.userId));
}

export function listEnhancedHandoffs(db: DatabaseSync, actor: LifecycleActor, ctx?: InboxReadCtx): EnhancedPodHandoff[] {
  const { roleId } = ctx ?? getEffectiveRoleId(db, actor);
  const podsMap = ctx?.podsMap ?? getPodsMap(db, actor.businessId);
  const usersMap = ctx?.usersMap ?? getUsersMap(db, actor.businessId);
  const rows = db
    .prepare('SELECT * FROM pod_handoff_items WHERE business_id = ? ORDER BY updated_at DESC LIMIT 300')
    .all(actor.businessId) as Array<Record<string, unknown>>;
  return rows
    .map((r) => mapHandoffRow(r, podsMap, usersMap))
    .filter((h) => canAccessHandoff(h, actor, roleId, podsMap));
}

export function actOnHandoffTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    itemId: string;
    operation: HandoffOperation;
    reason?: string;
    targetUserId?: string;
  }
): { handoff: EnhancedPodHandoff } {
  return runInTransaction(db, () => {
    // 1. Verify active user policy
    const { roleId, policy, auth } = getEffectiveRoleId(db, actor);
    if (policy && !policy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }

    // 2. Verify operation exists in official transition matrix
    const rule = HANDOFF_OPERATION_TRANSITIONS[params.operation];
    if (!rule) {
      throw new HttpServiceError(400, 'عملیات تحویل کار معتبر نیست.');
    }

    // 3. Load handoff inside actor's business
    const row = db
      .prepare('SELECT * FROM pod_handoff_items WHERE id = ? AND business_id = ?')
      .get(params.itemId, actor.businessId) as Record<string, unknown> | undefined;
    if (!row) {
      throw new HttpServiceError(404, 'مورد تحویل کار یافت نشد.');
    }

    const podsMap = getPodsMap(db, actor.businessId);
    const usersMap = getUsersMap(db, actor.businessId);
    const current = mapHandoffRow(row, podsMap, usersMap);

    // 4. Verify pod membership / assignment / privileged role
    if (!canAccessHandoff(current, actor, roleId, podsMap)) {
      throw new HttpServiceError(403, 'شما مجاز به اقدام روی این تحویل کار نیستید.');
    }

    // 5. Enforce strict canonical state transition matrix
    if (!rule.allowedFrom.includes(current.actionState)) {
      throw new HttpServiceError(
        409,
        `اجرای عملیات «${params.operation}» در وضعیت «${HANDOFF_STATE_LABEL_FA[current.actionState]}» مجاز نیست.`
      );
    }

    // 6. Enforce mandatory reason when required by operation
    const reason = params.reason ? String(params.reason).trim().slice(0, 400) : '';
    if (rule.requiresReason && reason.length < 2) {
      throw new HttpServiceError(400, 'برای این عملیات تحویل کار، ثبت دلیل الزامی است.');
    }

    // 7. Enforce policy approval limit / shift on final completion for financial handoffs
    const amountRial = current.amountRial ?? 0;
    if (params.operation === 'complete' && amountRial > 0 && policy) {
      const evalRes = evaluateUserPolicyAction({
        policy,
        amountRial,
        warehouseId: null,
        action: 'approve_posting',
      });
      if (!evalRes.allowed) {
        throw new HttpServiceError(403, evalRes.reasonFa || 'خارج از سقف تأیید مجاز.');
      }
    }

    // 8. Segregation of Duties on high-value completion
    const sodException =
      params.operation === 'complete'
        ? enforceSegregationOfDuties(db, actor, auth, {
            action: 'pod_handoff.complete',
            creatorUserId: current.createdByUserId,
            amountRial,
            justification: reason,
            refusalFa: 'تفکیک وظایف: تحویل‌دهنده مجاز به تکمیل نهایی مبلغ بالا نیست.',
          })
        : null;

    // 9. Derive next canonical state and deterministic stage (single source of truth)
    const nextState: HandoffActionState = rule.nextState;
    const nextStage: LifecycleStage = deriveStageFromHandoffState(nextState);
    let nextAssignee = current.assignedToUserId;
    const nowIso = new Date().toISOString();
    let acceptedAtIso = current.acceptedAtIso;
    let completedAtIso = current.completedAtIso;

    if (params.operation === 'accept') {
      acceptedAtIso = nowIso;
    } else if (params.operation === 'return') {
      nextAssignee = current.createdByUserId;
    } else if (params.operation === 'reassign') {
      if (!params.targetUserId || !usersMap.has(params.targetUserId)) {
        throw new HttpServiceError(400, 'کاربر مقصد معتبر در این کسب‌وکار انتخاب نشده است.');
      }
      nextAssignee = params.targetUserId;
    } else if (params.operation === 'complete') {
      completedAtIso = nowIso;
    }

    // 10. Persist atomic update + structured history event
    const updatedJalali = jalaliDateLabel(todayIsoDate());
    const historyEvent: HistoryEvent = {
      atIso: nowIso,
      actorId: actor.userId,
      actorName: actor.name,
      action: `${HANDOFF_STATE_LABEL_FA[nextState]} (${params.operation})`,
      fromState: current.actionState,
      toState: nextState,
      reason: reason || undefined,
    };
    const nextHistory = [...current.history, historyEvent];

    db.prepare(
      `UPDATE pod_handoff_items
       SET stage = ?, action_state = ?, assigned_to_user_id = ?, reason_text = ?,
           status_history_json = ?, accepted_at_iso = ?, completed_at_iso = ?,
           updated_at_jalali = ?, updated_at = ?
       WHERE id = ? AND business_id = ?`
    ).run(
      nextStage,
      nextState,
      nextAssignee ?? null,
      reason || current.reasonText || null,
      JSON.stringify(nextHistory),
      acceptedAtIso ?? null,
      completedAtIso ?? null,
      updatedJalali,
      nowIso,
      current.id,
      actor.businessId
    );
    db.prepare('UPDATE work_pods SET updated_at = ? WHERE id = ? AND business_id = ?').run(
      nowIso,
      current.podId,
      actor.businessId
    );

    // 11. Notify recipient when assigned to another user
    if (nextAssignee && nextAssignee !== actor.userId) {
      upsertNotificationTx(db, {
        businessId: actor.businessId,
        userId: nextAssignee,
        category: 'handoff',
        severity: nextState === 'rejected' ? 'warning' : 'info',
        title: `به‌روزرسانی تحویل کار (${HANDOFF_STATE_LABEL_FA[nextState]})`,
        body: `${actor.name}: «${current.titleFa}»${nextState === 'returned' ? ` · دلیل: ${reason}` : ''}`,
        entityType: 'pod_handoff',
        entityId: current.id,
        dedupeKey: `handoff:${current.id}:${nextState}:${nextAssignee}:${nextState === 'returned' ? nowIso : nowIso.slice(0, 13)}`,
      });
    }
    if (nextState === 'rejected') {
      tellMaker(db, actor, {
        makerId: current.createdByUserId, rejected: true, label: `تحویل کار «${current.titleFa}»`, reason,
        entityType: 'pod_handoff', entityId: current.id,
      });
    }

    // 12. Audit log with full before/after stage and state
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: `تحویل کار: ${HANDOFF_STATE_LABEL_FA[nextState]}`,
      targetType: 'pod_handoff',
      targetId: current.id,
      summary: `«${current.titleFa}» ← ${HANDOFF_STATE_LABEL_FA[nextState]}${reason ? ` (${reason})` : ''}`,
      beforeJson: JSON.stringify({
        operation: params.operation,
        actionState: current.actionState,
        stage: current.stage,
        assignedTo: current.assignedToUserId,
      }),
      afterJson: JSON.stringify({
        operation: params.operation,
        actionState: nextState,
        stage: nextStage,
        assignedTo: nextAssignee,
        reason,
        ...sodAudit(sodException),
      }),
    });

    const refreshed = db
      .prepare('SELECT * FROM pod_handoff_items WHERE id = ? AND business_id = ?')
      .get(current.id, actor.businessId) as Record<string, unknown>;
    return { handoff: mapHandoffRow(refreshed, podsMap, usersMap) };
  });
}

/** Whether the role check of a decision passes, without the decision itself. */
function allowed(check: () => unknown): boolean {
  try {
    check();
    return true;
  } catch (err) {
    if (err instanceof HttpServiceError) return false;
    throw err;
  }
}

const assertMayDecideInvoice = (db: DatabaseSync, actor: LifecycleActor, type: InvoiceRecord['type']) =>
  assertActorPermission(db, actor, invoiceConfirmPermissions(type), {}, 'نقش شما مجاز به تأیید یا رد این فاکتور نیست.');

export function listWorkApprovals(db: DatabaseSync, actor: LifecycleActor, ctx?: InboxReadCtx): WorkApprovalItem[] {
  const { roleId, policy, auth } = ctx ?? getEffectiveRoleId(db, actor);
  const usersMap = ctx?.usersMap ?? getUsersMap(db, actor.businessId);
  const podsMap = ctx?.podsMap ?? getPodsMap(db, actor.businessId);
  const withinShift = policy ? isWithinShiftWindow(policy.shift) : true;
  const list: WorkApprovalItem[] = [];

  // 1. Draft invoices (canonical owner: invoices)
  if (roleId !== 'warehouse' && roleId !== 'hr') {
    const partyFacts = new Map(
      (db
        .prepare('SELECT id, assigned_salesperson_id AS seller, customer_group AS grp FROM parties WHERE business_id = ?')
        .all(actor.businessId) as Array<{ id: string; seller: string | null; grp: string | null }>
      ).map((p) => [p.id, p])
    );
    const draftRows = db
      .prepare("SELECT data_json, status FROM invoices WHERE business_id = ? AND status = 'draft' ORDER BY created_at DESC LIMIT 100")
      .all(actor.businessId) as Array<{ data_json: string; status: string }>;
    const warehouses = getWarehousesMap(db, actor.businessId);
    const mayDecide = new Map<InvoiceRecord['type'], boolean>();
    const differences = loadPurchaseDifferences(db, actor.businessId);
    for (const r of draftRows) {
      const inv = safeJsonParse<InvoiceRecord | null>(r.data_json, null);
      if (!inv || !awaitsApproval(inv)) continue;
      if (!canSeeInvoice(auth, inv, (partyId) => partyFacts.get(partyId)?.seller === actor.userId)) continue;
      // Exactly the check that runs when the button is pressed.
      let canApprove = true;
      let selfBlocked = false;
      let blockedReasonFa: string | undefined;
      try {
        authorizeInvoicePosting(db, actor, {
          type: inv.type,
          amountRial: inv.grandTotalRial,
          warehouseId: inv.warehouseId,
          customerGroupId: partyFacts.get(inv.partyId)?.grp || undefined,
          creatorUserId: purchaseCheckedPerson(inv, actor.userId, differences.has(inv.id)),
        });
      } catch (err) {
        if (!(err instanceof HttpServiceError)) throw err;
        canApprove = false;
        selfBlocked = err.details?.selfApproval === true;
        blockedReasonFa = err.message;
      }
      const requesterName = usersMap.get(inv.createdBy)?.name ?? inv.createdBy;
      let canDecide = mayDecide.get(inv.type);
      if (canDecide === undefined) {
        canDecide = allowed(() => assertMayDecideInvoice(db, actor, inv.type));
        mayDecide.set(inv.type, canDecide);
      }
      const difference = differences.get(inv.id);
      const freeLines = freeOfChargeLines(inv);
      list.push({
        id: `draft_invoice:${inv.id}`,
        domainKind: 'draft_invoice',
        entityId: inv.id,
        title: `تأیید فاکتور ${inv.number} · ${inv.partyName}`,
        subtitle: inv.type === 'purchase' ? 'پیش‌نویس خرید' : inv.type === 'sale' ? 'پیش‌نویس فروش' : 'پیش‌نویس مرجوعی',
        requesterId: inv.createdBy,
        requesterName,
        whyAssignedFa: inv.approval
          ? `پس از ${inv.approval.decidedByName}: «${inv.approval.reason}» دوباره برای تأیید فرستاده شده است`
          : isPrivilegedRole(roleId)
            ? 'تأیید نهایی اسناد پیش‌نویس پیش از ثبت در دفتر کل'
            : 'مرتبط با محدوده فعالیت شما',
        amountRial: inv.grandTotalRial,
        impactSummaryFa:
          inv.type === 'purchase'
            ? `خروج وجه / افزایش بدهی به مبلغ ${formatToman(inv.grandTotalRial)}`
            : `افزایش درآمد / مطالبات به مبلغ ${formatToman(inv.grandTotalRial)}`,
        policyCompatible: canApprove,
        policyNoteFa: blockedReasonFa ?? (withinShift ? 'سازگار با سیاست و شیفت فعال' : 'خارج از ساعت شیفت'),
        hasDiscrepancy: inv.grandTotalRial <= 0 || freeLines.length > 0 || difference !== undefined,
        ...(freeLines.length > 0 ? { zeroPriceLines: freeLines } : {}),
        document: {
          lines: inv.lines.map((l) => ({ label: l.description, qty: l.qty, unit: l.unit, unitPriceRial: l.unitPriceRial, netRial: l.netRial })),
          lineDiscountRial: inv.lineDiscountTotalRial ?? 0,
          discountRial: inv.invoiceDiscountRial ?? 0,
          taxRial: inv.taxTotalRial ?? 0,
          paymentDueIso: inv.dueDateIso,
          warehouseName: inv.warehouseId ? warehouses.get(inv.warehouseId)?.name : undefined,
        },
        // The order's prices are for those who decide, not for everybody who may see that the draft exists.
        ...(difference && canDecide
          ? {
              purchaseDifference: {
                ...difference,
                lines: inv.lines.map((l) => ({ label: l.description, qty: l.qty, unitPriceRial: l.unitPriceRial })),
              },
            }
          : {}),
        onApproveEffectFa: inv.inventoryReceiptManaged
          ? 'فاکتور در دفتر ثبت می‌شود؛ کالا با رسید وارد انبار می‌شود و دوباره اضافه نمی‌شود.'
          : 'فاکتور در دفتر ثبت می‌شود و موجودی انبار تغییر می‌کند.',
        onRejectEffectFa: `سند از این فهرست بیرون می‌رود، ثبت نمی‌شود و ${requesterName} دلیل شما را می‌بیند. تا دوباره فرستاده نشود، کسی نمی‌تواند آن را تأیید کند.`,
        canApprove,
        canReject: canDecide,
        canRequestChanges: canDecide,
        blockedReasonFa,
        isSelfApprovalBlocked: selfBlocked,
        requiresSecondApprover: selfBlocked,
        documentStage: 'pending_approval',
        scopeWarehouseId: inv.warehouseId,
        // No due day: the invoice has a day of payment, the decision has none.
        createdAtIso: inv.createdAt,
        priority: inv.grandTotalRial >= 50_000_000 || !canApprove ? 'high' : 'medium',
      });
    }
  }

  // 2. Pending OCR review items (canonical owner: review_queue)
  if (roleId !== 'hr') {
    const ocrRows = db
      .prepare("SELECT data_json, status, verified_fields_json FROM review_queue WHERE business_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 80")
      .all(actor.businessId) as Array<{ data_json: string; status: string; verified_fields_json?: string | null }>;
    for (const r of ocrRows) {
      const item = safeJsonParse<OcrReviewItem | null>(r.data_json, null);
      if (!item || item.status !== 'pending') continue;
      if (!canSeeReviewItem(auth, item)) continue;
      const verified = safeJsonParse<string[]>(r.verified_fields_json, item.verifiedFields ?? []);
      const draft = buildOcrDocumentDraft(item, verified);
      const locked = draft.requiresManualLock;
      list.push({
        id: `ocr_review:${item.id}`,
        domainKind: 'ocr_review',
        entityId: item.id,
        title: `بازبینی سند OCR: ${item.title}`,
        subtitle: item.partyName || 'طرف‌حساب نامشخص',
        requesterId: 'system_ocr',
        requesterName: item.providerName || 'استخراج OCR',
        whyAssignedFa: locked
          ? 'فیلد با اطمینان پایین وجود دارد و تا بازبینی دستی قفل است'
          : 'اسکن آماده بررسی و انتقال به مرحله بعد',
        amountRial: draft.totalAmountRial.value,
        impactSummaryFa: `مبلغ استخراج‌شده: ${formatToman(draft.totalAmountRial.value)}`,
        policyCompatible: !locked,
        policyNoteFa: locked ? 'نیازمند تأیید دستی فیلدهای کم‌اطمینان پیش از ثبت' : 'فیلدها تأیید شده است',
        hasDiscrepancy: locked,
        onApproveEffectFa: 'سند وارد جریان بررسی/تأیید نهایی می‌شود؛ هیچ ثبت مستقیم بدون کنترل رخ نمی‌دهد.',
        onRejectEffectFa: 'آیتم با ثبت دلیل در صف بازبینی رد می‌شود.',
        canApprove: !locked && (isPrivilegedRole(roleId) || roleId === 'buyer' || roleId === 'sales'),
        canReject: allowed(() => assertCanPrepareInvoice(db, actor, item.invoiceType ?? 'sale')),
        canRequestChanges: false,
        blockedReasonFa: locked
          ? 'فیلد کم‌اطمینان OCR باید ابتدا در بخش بازبینی OCR تأیید دستی شود.'
          : !isPrivilegedRole(roleId) && roleId !== 'buyer' && roleId !== 'sales'
            ? 'نقش فعلی مجوز تأیید سند OCR را ندارد.'
            : undefined,
        isSelfApprovalBlocked: false,
        requiresSecondApprover: false,
        documentStage: 'pending',
        createdAtIso: item.createdAt,
        priority: locked ? 'high' : 'medium',
      });
    }
  }

  // 3. Work Pod handoffs needing approval (canonical owner: pod_handoff_items)
  const handoffRows = db
    .prepare(
      `SELECT * FROM pod_handoff_items WHERE business_id = ? AND stage IN ('needs_review', 'handed_off', 'approved', 'disputed')
         AND COALESCE(action_state, '') NOT IN ('returned', 'rejected') ORDER BY updated_at DESC LIMIT 80`
    )
    .all(actor.businessId) as Array<Record<string, unknown>>;
  for (const r of handoffRows) {
    const h = mapHandoffRow(r, podsMap, usersMap);
    if (!canAccessHandoff(h, actor, roleId, podsMap)) continue;
    const selfBlocked = !evaluateSegregationOfDuties({
      action: 'pod_handoff.complete',
      creatorUserId: h.createdByUserId,
      actorUserId: actor.userId,
      actorRole: actor.role,
      isOwner: auth.isOwnerOrAdmin,
      amountRial: h.amountRial ?? 0,
    }).allowed;
    const evalRes = policy
      ? evaluateUserPolicyAction({
          policy,
          amountRial: h.amountRial ?? 0,
          warehouseId: null,
          action: 'approve_posting',
        })
      : { allowed: true, requiresSecondApprover: false };
    const canApprove = Boolean(!selfBlocked && evalRes.allowed && (isPrivilegedRole(roleId) || h.assignedToUserId === actor.userId));
    list.push({
      id: `pod_handoff:${h.id}`,
      domainKind: 'pod_handoff',
      entityId: h.id,
      title: h.titleFa,
      subtitle: `${h.podName} · ${HANDOFF_STATE_LABEL_FA[h.actionState]}`,
      requesterId: h.createdByUserId,
      requesterName: h.creatorName,
      whyAssignedFa:
        h.assignedToUserId === actor.userId
          ? 'مستقیماً به شما در گروه تحویل شده است'
          : `ارجاع فعال در گروه «${h.podName}»`,
      amountRial: h.amountRial,
      impactSummaryFa: h.amountRial ? formatToman(h.amountRial) : 'کنترل و تطبیق عملیاتی بدون تغییر مستقیم دفتر کل',
      policyCompatible: evalRes.allowed && !selfBlocked,
      policyNoteFa: selfBlocked
        ? 'تفکیک وظایف: تحویل‌دهنده مجاز به تأیید نهایی نیست.'
        : !evalRes.allowed
          ? evalRes.reasonFa ?? 'محدودیت سیاست'
          : 'در محدوده اختیار فعال',
      hasDiscrepancy: h.stage === 'disputed' || h.lowConfidenceFields.length > 0,
      onApproveEffectFa: 'وضعیت ارجاع به مرحله بعدی چرخه کار منتقل و تاریخچه ممیزی ثبت می‌شود.',
      onRejectEffectFa: `تحویل از این فهرست بیرون می‌رود و ${h.creatorName} دلیل شما را می‌بیند.`,
      canApprove,
      canReject: HANDOFF_OPERATION_TRANSITIONS.reject.allowedFrom.includes(h.actionState),
      canRequestChanges: HANDOFF_OPERATION_TRANSITIONS.return.allowedFrom.includes(h.actionState),
      blockedReasonFa: selfBlocked
        ? 'تفکیک وظایف: تحویل‌دهنده نمی‌تواند ارجاع مبلغ بالا را تأیید کند.'
        : !evalRes.allowed
          ? evalRes.reasonFa
          : undefined,
      isSelfApprovalBlocked: selfBlocked,
      requiresSecondApprover: evalRes.requiresSecondApprover,
      documentStage: h.stage,
      createdAtIso: h.createdAtIso,
      dueDateIso: h.dueDateIso,
      priority: h.stage === 'disputed' ? 'critical' : h.priority,
    });
  }

  // 4. Payroll runs awaiting approval (STRICT: admin, hr, or accountant WITH explicit canAccessPayroll)
  if (hasPayrollAccess(roleId, policy)) {
    const prRows = db
      .prepare("SELECT * FROM payroll_runs WHERE business_id = ? AND status IN ('draft', 'accountant_review', 'approved') ORDER BY created_at DESC LIMIT 30")
      .all(actor.businessId) as Array<{
      id: string;
      period_jalali: string;
      status: PayrollRun['status'];
      lines_json: string;
      created_by: string;
      created_at: string;
    }>;
    for (const r of prRows) {
      const lines = safeJsonParse<Array<{ netPayableRial: number }>>(r.lines_json, []);
      const totalNet = lines.reduce((sum, l) => sum + (l.netPayableRial || 0), 0);
      const selfBlocked =
        r.status === 'accountant_review' &&
        !evaluateSegregationOfDuties({
          action: 'payroll.approve',
          creatorUserId: r.created_by,
          actorUserId: actor.userId,
          actorRole: actor.role,
          isOwner: auth.isOwnerOrAdmin,
        }).allowed;
      const canApprove = (roleId === 'admin' || roleId === 'accountant') && !selfBlocked && r.status === 'accountant_review';
      list.push({
        id: `payroll_run:${r.id}`,
        domainKind: 'payroll_run',
        entityId: r.id,
        title: `تأیید لیست حقوق ${payrollPeriodLabel(r.period_jalali)}`,
        subtitle: `${toPersianDigits(lines.length)} پرسنل · ${PAYROLL_STATUS_FA[r.status]}`,
        requesterId: r.created_by,
        requesterName: usersMap.get(r.created_by)?.name ?? r.created_by,
        whyAssignedFa: 'تأیید حقوق و دستمزد فقط در اختیار مدیر یا حسابدار است',
        amountRial: totalNet,
        impactSummaryFa: `جمع خالص پرداختی: ${formatToman(totalNet)}`,
        policyCompatible: canApprove,
        policyNoteFa: selfBlocked ? 'ایجادکننده مجاز به تأیید نهایی حقوق نیست.' : 'کنترل دوامضایی مالی',
        hasDiscrepancy: totalNet <= 0,
        onApproveEffectFa: 'لیست حقوق تأیید می‌شود؛ پرداخت و ثبت در دفتر جداگانه در صفحهٔ حقوق انجام می‌شود.',
        onRejectEffectFa:
          r.status === 'accountant_review'
            ? 'لیست حقوق برای اصلاح به پیش‌نویس برمی‌گردد و سازندهٔ آن دلیل شما را می‌بیند.'
            : 'این لیست منتظر تصمیم نیست و از اینجا برگردانده نمی‌شود.',
        canApprove,
        canReject: false,
        canRequestChanges: r.status === 'accountant_review' && (roleId === 'admin' || roleId === 'accountant'),
        blockedReasonFa: selfBlocked
          ? 'تفکیک وظایف: ایجادکننده لیست حقوق نمی‌تواند تأیید نهایی کند.'
          : r.status === 'draft'
            ? 'این لیست هنوز پیش‌نویس است؛ اول در صفحهٔ حقوق برای بررسی فرستاده شود.'
            : r.status === 'approved'
              ? 'این لیست تأیید شده است؛ پرداخت آن در صفحهٔ حقوق ثبت می‌شود.'
              : !canApprove
                ? 'فقط مدیر یا حسابدار مجاز به تأیید لیست حقوق است.'
                : undefined,
        isSelfApprovalBlocked: selfBlocked,
        requiresSecondApprover: true,
        documentStage: r.status === 'approved' ? 'approved' : r.status === 'accountant_review' ? 'accountant_review' : 'draft',
        createdAtIso: r.created_at,
        priority: 'high',
      });
    }
  }

  return list;
}

export interface ApprovalDecisionResult {
  ok: boolean;
  /** Made from the state the document is in after the decision. */
  statusMessage: string;
  newStage?: string;
  /** The state of the request itself: a returned document is a `draft` again with a `returned` request. */
  requestStatus?: ApprovalRequest['status'] | 'approved';
}

/** Tells whoever made the document what was decided and why. Returns their name when they were told. */
function tellMaker(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { makerId?: string | null; rejected: boolean; label: string; reason: string; entityType: string; entityId: string }
): string | null {
  if (!params.makerId || params.makerId === actor.userId) return null;
  const maker = getUsersMap(db, actor.businessId).get(params.makerId);
  if (!maker) return null;
  upsertNotificationTx(db, {
    businessId: actor.businessId,
    userId: maker.id,
    category: 'approval',
    severity: 'warning',
    title: params.rejected ? `${params.label} رد شد` : `${params.label} برای اصلاح برگشت`,
    body: `${actor.name}: «${params.reason}»`,
    entityType: params.entityType,
    entityId: params.entityId,
    dedupeKey: `approval_${params.rejected ? 'rejected' : 'returned'}:${params.entityId}:${new Date().toISOString()}`,
  });
  return maker.name;
}

const toldFa = (name: string | null) => (name ? ` و به ${name} خبر داده شد` : '');

function saveInvoiceApprovalTx(
  db: DatabaseSync,
  inv: InvoiceRecord,
  rowVersion: number | null,
  status: 'draft' | 'rejected',
  approval: ApprovalRequest
): InvoiceRecord {
  const nowIso = new Date().toISOString();
  const updated: InvoiceRecord = { ...inv, status, approval, version: (rowVersion ?? inv.version ?? 1) + 1, updatedAt: nowIso };
  db.prepare('UPDATE invoices SET status = ?, data_json = ?, version = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
    status, JSON.stringify(updated), updated.version ?? 1, nowIso, inv.id, inv.businessId
  );
  return updated;
}

function loadInvoiceForDecision(db: DatabaseSync, actor: LifecycleActor, invoiceId: string) {
  const row = db
    .prepare(
      `SELECT i.data_json, i.status, i.version, p.assigned_salesperson_id AS seller
       FROM invoices i LEFT JOIN parties p ON p.id = i.party_id AND p.business_id = i.business_id
       WHERE i.id = ? AND i.business_id = ?`
    )
    .get(invoiceId, actor.businessId) as
    | { data_json: string; status: string; version: number | null; seller: string | null }
    | undefined;
  if (!row) throw new HttpServiceError(404, 'پیش‌نویس فاکتور یافت نشد.');
  const inv = safeJsonParse<InvoiceRecord | null>(row.data_json, null);
  if (!inv) throw new HttpServiceError(500, 'داده فاکتور معتبر نیست.');
  return { row, inv };
}

/**
 * The maker sends a returned or rejected invoice for approval again. Until then nobody can approve it.
 */
export function sendForApprovalAgainTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  invoiceId: string
): { invoice: InvoiceRecord; statusMessage: string } {
  return runInTransaction(db, () => {
    const { row, inv } = loadInvoiceForDecision(db, actor, invoiceId);
    const auth = assertCanPrepareInvoice(db, actor, inv.type, inv.docKind);
    if (!canSeeInvoice(auth, inv, () => row.seller === actor.userId)) {
      throw new HttpServiceError(403, 'این سند در محدودهٔ کار شما نیست.');
    }
    if ((row.status !== 'draft' && row.status !== 'rejected') || !inv.approval || inv.approval.status === 'requested') {
      throw new HttpServiceError(409, 'این سند برگشت نخورده است که دوباره فرستاده شود.');
    }
    const before = inv.approval;
    const invoice = saveInvoiceApprovalTx(db, inv, row.version, 'draft', {
      ...before,
      status: 'requested',
      sentAgainAtIso: new Date().toISOString(),
    });
    if (before.decidedBy !== actor.userId) {
      upsertNotificationTx(db, {
        businessId: actor.businessId,
        userId: before.decidedBy,
        category: 'approval',
        severity: 'info',
        title: `${inv.number} دوباره برای تأیید فرستاده شد`,
        body: `${actor.name}: ${inv.partyName} · ${formatToman(inv.grandTotalRial)}`,
        entityType: 'invoice',
        entityId: inv.id,
        dedupeKey: `approval_sent_again:${inv.id}:${invoice.version}`,
      });
    }
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'فرستادن دوباره برای تأیید',
      targetType: 'invoice',
      targetId: inv.id,
      summary: `${inv.number} پس از «${before.reason}» دوباره برای تأیید فرستاده شد`,
      beforeJson: JSON.stringify({ status: row.status, requestStatus: before.status }),
      afterJson: JSON.stringify({ status: 'draft', requestStatus: 'requested' }),
    });
    return { invoice, statusMessage: `${inv.number} دوباره برای تأیید فرستاده شد.` };
  });
}

export function decideApprovalTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    domainKind: ApprovalDomainKind;
    entityId: string;
    decision: 'approve' | 'reject' | 'request_changes';
    reason?: string;
    /** The reason is why a purchase bill is posted although it differs from its order or receipt. */
    acceptDifference?: boolean;
    /** The reason is why goods without a price are free. */
    confirmFree?: boolean;
    /** They were told that the sale goes above the customer's credit limit. */
    acceptOverCredit?: boolean;
  }
): ApprovalDecisionResult {
  return runInTransaction(db, () => {
    const { roleId, policy, auth } = getEffectiveRoleId(db, actor);
    if (policy && !policy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }

    const reason = params.reason ? String(params.reason).trim().slice(0, 400) : '';
    if ((params.decision === 'reject' || params.decision === 'request_changes') && reason.length < 2) {
      throw new HttpServiceError(
        400,
        params.decision === 'reject'
          ? 'برای رد درخواست، ثبت دلیل الزامی است.'
          : 'برای درخواست اصلاح، مشخص کردن موارد نیازمند اصلاح الزامی است.'
      );
    }

    // Re-validate live state against backend authority before mutating any domain entity
    if (params.domainKind === 'draft_invoice') {
      const { row: invRow, inv } = loadInvoiceForDecision(db, actor, params.entityId);
      assertMayDecideInvoice(db, actor, inv.type);
      if (!canSeeInvoice(auth, inv, () => invRow.seller === actor.userId)) {
        throw new HttpServiceError(403, 'این سند در محدودهٔ کار شما نیست.');
      }
      if (invRow.status !== 'draft' || !awaitsApproval(inv)) {
        throw new HttpServiceError(
          409,
          invRow.status === 'draft' && inv.docKind && inv.docKind !== 'invoice'
            ? 'این سند هنوز فاکتور نیست و تأیید یا رد نمی‌شود.'
            : (invRow.status === 'draft' || invRow.status === 'rejected') && inv.approval && inv.approval.status !== 'requested'
              ? `${inv.approval.decidedByName} قبلاً دربارهٔ این سند تصمیم گرفته است و هنوز دوباره برای تأیید فرستاده نشده است.`
              : 'این سند قبلاً تأیید یا تغییر وضعیت یافته است.'
        );
      }

      if (params.decision === 'approve') {
        // Ceiling, shift and maker-checker are enforced inside the confirm step itself.
        const { invoice } = confirmDraftInvoiceTx(db, {
          actor,
          invoiceId: params.entityId,
          acceptedDifferenceReason: params.acceptDifference ? reason : undefined,
          freeGoodsReason: params.confirmFree ? reason : undefined,
          acceptOverCredit: params.acceptOverCredit === true,
        });
        return {
          ok: true,
          statusMessage: `فاکتور ${invoice.number} تأیید و در دفتر ثبت شد.`,
          newStage: invoice.status,
          requestStatus: 'approved',
        };
      }

      const rejected = params.decision === 'reject';
      const requestStatus = rejected ? 'rejected' : 'returned';
      const decided = saveInvoiceApprovalTx(db, inv, invRow.version, rejected ? 'rejected' : 'draft', {
        status: requestStatus,
        reason,
        decidedBy: actor.userId,
        decidedByName: actor.name,
        decidedAtIso: new Date().toISOString(),
      });
      insertAuditLogRow(db, {
        businessId: actor.businessId,
        userId: actor.userId,
        userName: actor.name,
        userRole: actor.role,
        action: rejected ? 'رد درخواست تأیید فاکتور' : 'درخواست اصلاح فاکتور',
        targetType: 'invoice',
        targetId: params.entityId,
        summary: `${inv.number}: ${reason}`,
        beforeJson: JSON.stringify({ status: invRow.status }),
        afterJson: JSON.stringify({ status: decided.status, requestStatus, reason }),
      });
      const told = tellMaker(db, actor, {
        makerId: inv.createdBy, rejected, label: inv.number, reason, entityType: 'invoice', entityId: inv.id,
      });
      return {
        ok: true,
        statusMessage: rejected ? `${inv.number} رد شد${toldFa(told)}.` : `${inv.number} برای اصلاح برگشت${toldFa(told)}.`,
        newStage: decided.status,
        requestStatus,
      };
    }

    if (params.domainKind === 'pod_handoff') {
      const hRow = db
        .prepare('SELECT * FROM pod_handoff_items WHERE id = ? AND business_id = ?')
        .get(params.entityId, actor.businessId) as Record<string, unknown> | undefined;
      if (!hRow) throw new HttpServiceError(404, 'مورد تحویل کار یافت نشد.');
      const currentStage = String(hRow.stage) as LifecycleStage;
      const currentState = (String(hRow.action_state || '') ||
        deriveDefaultHandoffStateFromStage(currentStage)) as HandoffActionState;

      if (params.decision === 'approve') {
        if (currentState === 'completed' || currentState === 'cancelled') {
          throw new HttpServiceError(409, 'این تحویل کار قبلاً نهایی یا لغو شده است.');
        }
        if (hRow.action_state === 'returned' || hRow.action_state === 'rejected') {
          throw new HttpServiceError(409, 'این تحویل کار برگشته است؛ تا دوباره فرستاده نشود تأیید نمی‌شود.');
        }
        const op: HandoffOperation =
          currentState === 'accepted' || currentState === 'in_progress' ? 'complete' : 'accept';
        const { handoff } = actOnHandoffTx(db, actor, {
          itemId: params.entityId,
          operation: op,
          reason: reason || undefined,
        });
        return {
          ok: true,
          statusMessage:
            op === 'complete'
              ? 'تحویل کار تأیید و تکمیل نهایی شد.'
              : 'تحویل کار پذیرفته و تأیید شد.',
          newStage: handoff.stage,
          requestStatus: 'approved',
        };
      }

      const { handoff } = actOnHandoffTx(db, actor, {
        itemId: params.entityId,
        operation: params.decision === 'reject' ? 'reject' : 'return',
        reason,
      });
      const told = handoff.createdByUserId === actor.userId ? null : handoff.creatorName;
      return {
        ok: true,
        statusMessage:
          handoff.actionState === 'rejected' ? `تحویل کار رد شد${toldFa(told)}.` : `تحویل کار برای اصلاح برگشت${toldFa(told)}.`,
        newStage: handoff.stage,
        requestStatus: handoff.actionState === 'rejected' ? 'rejected' : 'returned',
      };
    }

    if (params.domainKind === 'payroll_run') {
      if (!hasPayrollAccess(roleId, policy) || (roleId !== 'admin' && roleId !== 'accountant')) {
        throw new HttpServiceError(403, 'فقط مدیر یا حسابدار دارای مجوز حقوق مجاز به تصمیم‌گیری روی لیست حقوق است.');
      }
      // A decision belongs to a list under review. Sending, paying and posting are steps of their own on the payroll page.
      if (params.decision === 'approve') {
        transitionPayrollRunTx(db, actor, { runId: params.entityId, nextStatus: 'approved', expectedStatus: 'accountant_review' });
        return { ok: true, statusMessage: 'لیست حقوق تأیید شد؛ پرداخت آن در صفحهٔ حقوق ثبت می‌شود.', newStage: 'approved' };
      }

      if (params.decision === 'reject') {
        throw new HttpServiceError(409, 'لیست حقوق رد نمی‌شود؛ آن را برای اصلاح برگردانید.');
      }
      const pr = db
        .prepare('SELECT created_by FROM payroll_runs WHERE id = ? AND business_id = ?')
        .get(params.entityId, actor.businessId) as { created_by: string } | undefined;
      if (!pr) throw new HttpServiceError(404, 'لیست حقوق یافت نشد.');
      const { payrollRun: returnedRun } = transitionPayrollRunTx(db, actor, {
        runId: params.entityId, nextStatus: 'draft', expectedStatus: 'accountant_review',
      });
      insertAuditLogRow(db, {
        businessId: actor.businessId,
        userId: actor.userId,
        userName: actor.name,
        userRole: actor.role,
        action: 'درخواست اصلاح لیست حقوق',
        targetType: 'payroll_run',
        targetId: params.entityId,
        summary: reason,
      });
      const told = tellMaker(db, actor, {
        makerId: pr.created_by, rejected: false, label: 'لیست حقوق', reason, entityType: 'payroll_run', entityId: params.entityId,
      });
      return {
        ok: true,
        statusMessage: `لیست حقوق برای اصلاح به پیش‌نویس برگشت${toldFa(told)}.`,
        newStage: returnedRun.status,
        requestStatus: 'returned',
      };
    }

    if (params.domainKind === 'ocr_review') {
      const rRow = db
        .prepare('SELECT data_json, status, verified_fields_json FROM review_queue WHERE id = ? AND business_id = ?')
        .get(params.entityId, actor.businessId) as
        | { data_json: string; status: string; verified_fields_json?: string | null }
        | undefined;
      if (!rRow) throw new HttpServiceError(404, 'آیتم بازبینی OCR یافت نشد.');
      if (rRow.status !== 'pending') {
        throw new HttpServiceError(409, 'این آیتم OCR قبلاً تعیین تکلیف شده است.');
      }
      if (params.decision === 'reject') {
        const item = safeJsonParse<OcrReviewItem | null>(rRow.data_json, null);
        assertCanPrepareInvoice(db, actor, item?.invoiceType ?? 'sale');
        if (item) {
          item.status = 'rejected';
          item.rejectionReason = reason;
          db.prepare("UPDATE review_queue SET status = 'rejected', data_json = ? WHERE id = ? AND business_id = ?").run(
            JSON.stringify(item),
            params.entityId,
            actor.businessId
          );
        }
        insertAuditLogRow(db, {
          businessId: actor.businessId,
          userId: actor.userId,
          userName: actor.name,
          userRole: actor.role,
          action: 'رد سند OCR',
          targetType: 'review_queue',
          targetId: params.entityId,
          summary: reason,
        });
        const told = tellMaker(db, actor, {
          makerId: findReviewItemSubmitter(db, actor.businessId, params.entityId),
          rejected: true, label: item?.title ? `«${item.title}»` : 'عکس سند', reason, entityType: 'review_queue', entityId: params.entityId,
        });
        return { ok: true, statusMessage: `عکس سند رد شد${toldFa(told)}.`, newStage: 'rejected', requestStatus: 'rejected' };
      }
      if (params.decision === 'request_changes') {
        throw new HttpServiceError(409, 'عکس سند برای اصلاح برگردانده نمی‌شود؛ آن را در بررسی عکس اصلاح کنید یا رد کنید.');
      }
      throw new HttpServiceError(
        400,
        'برای تأیید و ثبت قطعی اسناد OCR، ابتدا از بخش «صف اسکن و بازبینی» فیلدها را تطبیق دهید.'
      );
    }

    throw new HttpServiceError(400, 'نوع درخواست تأیید پشتیبانی نمی‌شود.');
  });
}

interface StoredCommandPreview {
  titleFa?: string;
  editableFields?: Array<{ labelFa?: string; value?: unknown; type?: string; options?: Array<{ value: string; labelFa: string }> }>;
  summary?: { lines?: Array<{ description?: string; qty?: number; unit?: string; unitPriceFormatted?: string }> };
}

/** What a waiting command will make, in words: the approver must not press a button without seeing it. */
function missionPreview(raw: unknown): AiMission['preview'] {
  const preview = safeJsonParse<StoredCommandPreview | null>(raw as string | null, null);
  if (!preview) return undefined;
  const fields = (preview.editableFields ?? []).flatMap((f) => {
    const value = String(f.value ?? '').trim();
    const shown = f.options?.find((o) => o.value === value)?.labelFa ?? (f.type === 'date' && value ? jalaliDateLabel(value.slice(0, 10)) : value);
    return shown ? [`${f.labelFa}: ${shown}`] : [];
  });
  const lines = (preview.summary?.lines ?? []).map(
    (l) => `${l.description}: ${toPersianDigits(l.qty ?? 0)} ${l.unit ?? ''}${l.unitPriceFormatted ? `، قیمت هر واحد: ${l.unitPriceFormatted}` : ''}`
  );
  return { titleFa: String(preview.titleFa ?? ''), rows: [...fields, ...lines] };
}

/** Only a command that was prepared with an action to carry out can be confirmed. */
const missionCanExecute = (r: Record<string, unknown>): boolean =>
  safeJsonParse<Array<{ toolRef?: string }>>(r.command_plan_json as string | null, []).some((s) => s.toolRef?.startsWith('submit_'));

function mapMissionRow(r: Record<string, unknown>): AiMission {
  return {
    canExecute: missionCanExecute(r),
    preview: String(r.status) === 'waiting_approval' ? missionPreview(r.command_preview_json) : undefined,
    id: String(r.id),
    businessId: String(r.business_id),
    agentName: String(r.agent_name),
    missionType: String(r.mission_type),
    title: String(r.title),
    goal: String(r.goal),
    initiatedByUserId: String(r.initiated_by_user_id),
    initiatedByName: String(r.initiated_by_name),
    authorizedScope: safeJsonParse(r.authorized_scope_json as string, {}),
    inputRefs: safeJsonParse(r.input_refs_json as string, []),
    plannedActions: safeJsonParse(r.planned_actions_json as string, []),
    executedSteps: safeJsonParse(r.executed_steps_json as string, []),
    status: String(r.status) as AiMissionStatus,
    requiresApproval: Number(r.requires_approval) === 1,
    outputRefs: safeJsonParse(r.output_refs_json as string, []),
    errorDetails: r.error_details ? String(r.error_details) : undefined,
    retryCount: Number(r.retry_count ?? 0),
    aiUsage: safeJsonParse(r.ai_usage_json as string, { provider: 'deterministic_engine' }),
    sourceAutomationId: r.source_automation_id ? String(r.source_automation_id) : undefined,
    startedAtIso: String(r.started_at_iso),
    completedAtIso: r.completed_at_iso ? String(r.completed_at_iso) : undefined,
    updatedAtIso: String(r.updated_at_iso),
  };
}

function isHrOrPayrollMission(mission: AiMission): boolean {
  const scope = mission.authorizedScope ?? {};
  const domain = String(scope.missionDomain ?? '').toLowerCase();
  return (
    domain === 'hr' ||
    domain === 'payroll' ||
    /payroll|hr_/.test(mission.missionType.toLowerCase()) ||
    isSensitiveHrEvent(`${mission.title} ${mission.goal}`)
  );
}

export function canViewAiMission(
  mission: AiMission,
  actor: LifecycleActor,
  roleId: RoleId,
  policy: UserPolicy | null
): boolean {
  if (policy && !policy.active) return false;
  if (mission.businessId !== actor.businessId) return false;

  const scope = mission.authorizedScope ?? {};
  // 1. Tenant scope check
  if (typeof scope.tenantId === 'string' && scope.tenantId && scope.tenantId !== actor.businessId) {
    return false;
  }

  // 2. HR / Payroll sensitivity check BEFORE any initiator or accountant shortcut
  if (isHrOrPayrollMission(mission) && !hasPayrollAccess(roleId, policy)) {
    return false;
  }

  // 3. Explicit allowedUserIds / allowedRoles in authorizedScope
  const allowedRoles = Array.isArray(scope.allowedRoles)
    ? scope.allowedRoles.map(String)
    : undefined;
  const allowedUserIds = Array.isArray(scope.allowedUserIds)
    ? scope.allowedUserIds.map(String)
    : undefined;
  const allowedWarehouseIds = Array.isArray(scope.allowedWarehouseIds)
    ? scope.allowedWarehouseIds.map(String)
    : undefined;
  const sensitivity = String(scope.sensitivity ?? 'normal').toLowerCase();

  if (roleId === 'admin') return true;

  if (allowedUserIds && allowedUserIds.length > 0 && !allowedUserIds.includes(actor.userId)) {
    return false;
  }
  if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(roleId) && !allowedRoles.includes(actor.role)) {
    return false;
  }
  if (sensitivity === 'restricted' && roleId !== 'accountant' && roleId !== 'hr') {
    return false;
  }
  if (sensitivity === 'high' && !isPrivilegedRole(roleId) && roleId !== 'hr') {
    return false;
  }

  // An explicit warehouse scope is a hard boundary. Missing or empty actor scope
  // grants zero access; it must never silently turn into unrestricted visibility.
  if (allowedWarehouseIds !== undefined && !isPrivilegedRole(roleId)) {
    const actorWarehouseIds = policy?.allowedWarehouseIds ?? [];
    if (allowedWarehouseIds.length === 0 || actorWarehouseIds.length === 0) return false;
    const intersects = allowedWarehouseIds.some((wid) => actorWarehouseIds.includes(wid));
    if (!intersects) return false;
  }

  // 4. Default role-domain allowlist (NO open fallback!)
  if (isPrivilegedRole(roleId)) return true;
  if (roleId === 'hr') return isHrOrPayrollMission(mission);
  if (mission.initiatedByUserId === actor.userId && sensitivity === 'normal') return true;

  if (roleId === 'warehouse') {
    return ['expiry_watch', 'low_stock'].includes(mission.missionType);
  }
  if (roleId === 'buyer') {
    return ['expiry_watch', 'low_stock', 'price_watch'].includes(mission.missionType);
  }
  if (roleId === 'sales') {
    return ['overdue_followup', 'low_stock'].includes(mission.missionType);
  }
  return false;
}

export function canRetryAiMission(
  mission: AiMission,
  actor: LifecycleActor,
  roleId: RoleId,
  policy: UserPolicy | null
): boolean {
  if (!canViewAiMission(mission, actor, roleId, policy)) return false;
  if (roleId === 'admin') return true;

  const scope = mission.authorizedScope ?? {};
  const allowRetryRoles = Array.isArray(scope.allowRetryRoles)
    ? scope.allowRetryRoles.map(String)
    : undefined;
  if (allowRetryRoles && allowRetryRoles.length > 0) {
    return allowRetryRoles.includes(roleId) || allowRetryRoles.includes(actor.role);
  }
  if (isHrOrPayrollMission(mission) && !hasPayrollAccess(roleId, policy)) {
    return false;
  }
  if (isPrivilegedRole(roleId)) return true;
  const sensitivity = String(scope.sensitivity ?? 'normal').toLowerCase();
  return mission.initiatedByUserId === actor.userId && sensitivity === 'normal';
}

export function listAiMissions(db: DatabaseSync, actor: LifecycleActor, ctx?: InboxReadCtx): AiMission[] {
  const { roleId, policy } = ctx ?? getEffectiveRoleId(db, actor);
  const rows = db
    .prepare('SELECT * FROM ai_missions WHERE business_id = ? ORDER BY updated_at_iso DESC LIMIT 100')
    .all(actor.businessId) as Array<Record<string, unknown>>;
  return rows
    .map(mapMissionRow)
    .filter((m) => canViewAiMission(m, actor, roleId, policy));
}

export function recordAutomationMissionTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  automationId: string,
  resultSummary: string,
  status: 'completed' | 'failed',
  errorDetails?: string
): AiMission {
  const auto = db
    .prepare('SELECT * FROM automations WHERE id = ? AND business_id = ?')
    .get(automationId, actor.businessId) as { id: string; title: string; trigger_type: string; action_summary: string } | undefined;
  const id = `msn_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const nowIso = new Date().toISOString();
  const mission: AiMission = {
    id,
    businessId: actor.businessId,
    agentName: 'Beris Rule Engine',
    missionType: auto?.trigger_type ?? 'daily_briefing',
    title: auto?.title ?? 'اجرای پایش هوشمند',
    goal: auto?.action_summary ?? 'تحلیل قطعی داده‌های کسب‌وکار',
    initiatedByUserId: actor.userId,
    initiatedByName: actor.name,
    authorizedScope: { role: actor.role, readOnly: true },
    inputRefs: auto ? [{ type: 'automation', id: auto.id, label: auto.title }] : [],
    plannedActions: ['خواندن داده‌های واقعی در محدوده مجاز', 'ثبت خلاصه نتیجه بدون تغییر دفتر کل'],
    executedSteps: [
      { label: 'اجرای قانون پایش', status: status === 'completed' ? 'done' : 'failed', atIso: nowIso, note: resultSummary },
    ],
    status,
    requiresApproval: false,
    outputRefs: [{ type: 'summary', id, label: resultSummary }],
    errorDetails,
    retryCount: 0,
    aiUsage: { provider: 'deterministic_engine' },
    sourceAutomationId: auto?.id,
    startedAtIso: nowIso,
    completedAtIso: nowIso,
    updatedAtIso: nowIso,
  };

  db.prepare(
    `INSERT INTO ai_missions (
      id, business_id, agent_name, mission_type, title, goal,
      initiated_by_user_id, initiated_by_name, authorized_scope_json,
      input_refs_json, planned_actions_json, executed_steps_json,
      status, requires_approval, output_refs_json, error_details,
      retry_count, ai_usage_json, source_automation_id, started_at_iso,
      completed_at_iso, updated_at_iso
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?)`
  ).run(
    mission.id,
    mission.businessId,
    mission.agentName,
    mission.missionType,
    mission.title,
    mission.goal,
    mission.initiatedByUserId,
    mission.initiatedByName,
    JSON.stringify(mission.authorizedScope),
    JSON.stringify(mission.inputRefs),
    JSON.stringify(mission.plannedActions),
    JSON.stringify(mission.executedSteps),
    mission.status,
    JSON.stringify(mission.outputRefs),
    mission.errorDetails ?? null,
    JSON.stringify(mission.aiUsage),
    mission.sourceAutomationId ?? null,
    mission.startedAtIso,
    mission.completedAtIso ?? null,
    mission.updatedAtIso
  );
  return mission;
}

export function retryAiMissionTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  missionId: string
): { mission: AiMission } {
  // Build the (read-only, permission-scoped) snapshot BEFORE taking the write lock: it is heavy and
  // only feeds the summary text. Everything authoritative is re-validated inside the transaction.
  let preSnapshot: ReturnType<typeof getUserScopedWorkspaceSnapshot> | null = null;
  {
    const preRow = db
      .prepare('SELECT * FROM ai_missions WHERE id = ? AND business_id = ?')
      .get(missionId, actor.businessId) as Record<string, unknown> | undefined;
    const preMission = preRow ? mapMissionRow(preRow) : null;
    // Only pay for the snapshot when the actor may actually retry; the transaction below still
    // re-checks and is the one that reports 403/404.
    const preAccess = preMission ? getEffectiveRoleId(db, actor) : null;
    const preAllowed =
      !!preMission &&
      !!preAccess &&
      !(preAccess.policy && !preAccess.policy.active) &&
      canRetryAiMission(preMission, actor, preAccess.roleId, preAccess.policy);
    if (preAllowed && preMission?.sourceAutomationId) {
      const preAuto = db
        .prepare('SELECT id FROM automations WHERE id = ? AND business_id = ?')
        .get(preMission.sourceAutomationId, actor.businessId);
      if (preAuto) {
        preSnapshot = getUserScopedWorkspaceSnapshot(db, actor, { includeWorkTasks: false });
      }
    }
  }
  return runInTransaction(db, () => {
    const { roleId, policy } = getEffectiveRoleId(db, actor);
    if (policy && !policy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }
    const row = db
      .prepare('SELECT * FROM ai_missions WHERE id = ? AND business_id = ?')
      .get(missionId, actor.businessId) as Record<string, unknown> | undefined;
    if (!row) throw new HttpServiceError(404, 'مأموریت AI یافت نشد.');
    const mission = mapMissionRow(row);
    if (!canRetryAiMission(mission, actor, roleId, policy)) {
      throw new HttpServiceError(403, 'مجوز اجرای مجدد این مأموریت را ندارید.');
    }
    if (!mission.sourceAutomationId) {
      throw new HttpServiceError(400, 'این مأموریت به هیچ قانون اتوماسیون قابل اجرای مجدد متصل نیست.');
    }
    const autoRow = db
      .prepare('SELECT * FROM automations WHERE id = ? AND business_id = ?')
      .get(mission.sourceAutomationId, actor.businessId) as
      | { id: string; prompt_text: string; title: string }
      | undefined;
    if (!autoRow) {
      throw new HttpServiceError(404, 'قانون اتوماسیون منبع یافت نشد.');
    }

    const snapshot = preSnapshot ?? getUserScopedWorkspaceSnapshot(db, actor, { includeWorkTasks: false });
    const resultSummary = runAutomationCheck(snapshot, autoRow.prompt_text);

    const nowIso = new Date().toISOString();
    const nextSteps = [
      ...mission.executedSteps,
      { label: 'اجرای مجدد مجاز', status: 'done' as const, atIso: nowIso, note: resultSummary },
    ];
    const nextOutputs = [{ type: 'summary', id: mission.id, label: resultSummary }];
    db.prepare(
      `UPDATE ai_missions
       SET status = 'completed', error_details = NULL, retry_count = retry_count + 1,
           executed_steps_json = ?, output_refs_json = ?, completed_at_iso = ?, updated_at_iso = ?
       WHERE id = ? AND business_id = ?`
    ).run(
      JSON.stringify(nextSteps),
      JSON.stringify(nextOutputs),
      nowIso,
      nowIso,
      mission.id,
      actor.businessId
    );
    db.prepare('UPDATE automations SET last_run_at = ?, last_result_summary = ? WHERE id = ? AND business_id = ?').run(
      nowIso,
      resultSummary,
      autoRow.id,
      actor.businessId
    );
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'اجرای مجدد مأموریت AI',
      targetType: 'ai_mission',
      targetId: mission.id,
      summary: `Retry مأموریت «${mission.title}»: ${resultSummary}`,
    });

    const refreshed = db
      .prepare('SELECT * FROM ai_missions WHERE id = ? AND business_id = ?')
      .get(mission.id, actor.businessId) as Record<string, unknown>;
    return { mission: mapMissionRow(refreshed) };
  });
}

export function decideAiMissionTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { missionId: string; decision: 'approve' | 'reject'; reason?: string }
): { mission: AiMission; statusMessage: string } {
  return runInTransaction(db, () => {
    const { roleId, policy } = getEffectiveRoleId(db, actor);
    if (policy && !policy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }
    if (!isPrivilegedRole(roleId) && roleId !== 'hr') {
      throw new HttpServiceError(403, 'تأیید یا رد مأموریت حساس AI فقط برای مدیر یا حسابدار مجاز است.');
    }
    const row = db
      .prepare('SELECT * FROM ai_missions WHERE id = ? AND business_id = ?')
      .get(params.missionId, actor.businessId) as Record<string, unknown> | undefined;
    if (!row) throw new HttpServiceError(404, 'مأموریت AI یافت نشد.');
    const mission = mapMissionRow(row);
    if (!canViewAiMission(mission, actor, roleId, policy)) {
      throw new HttpServiceError(403, 'شما مجاز به مشاهده یا تصمیم‌گیری روی این مأموریت نیستید.');
    }
    if (isHrOrPayrollMission(mission) && !hasPayrollAccess(roleId, policy)) {
      throw new HttpServiceError(403, 'تصمیم‌گیری روی مأموریت‌های حقوق و دستمزد نیازمند مجوز صریح است.');
    }
    const reason = params.reason ? String(params.reason).trim().slice(0, 300) : '';
    if (params.decision === 'reject' && reason.length < 2) {
      throw new HttpServiceError(400, 'برای رد مأموریت AI، ثبت دلیل الزامی است.');
    }
    if (mission.status !== 'waiting_approval') {
      throw new HttpServiceError(409, `این مورد دیگر منتظر تأیید نیست (${MISSION_STATUS_LABEL_FA[mission.status]}).`);
    }
    const readMission = () =>
      mapMissionRow(
        db.prepare('SELECT * FROM ai_missions WHERE id = ? AND business_id = ?').get(mission.id, actor.businessId) as Record<string, unknown>
      );

    if (params.decision === 'approve') {
      if (!mission.canExecute) {
        throw new HttpServiceError(409, 'این مورد کاری برای اجرا ندارد؛ فقط می‌توانید آن را با نوشتن دلیل کنار بگذارید.');
      }
      // Confirming is running it: what it makes, or why it could not, is the answer.
      const done = executeAiCommandMission(db, actor, { missionId: mission.id, confirmed: true });
      if (!done.verified) {
        throw new HttpServiceError(409, `کار انجام نشد و چیزی ثبت نشد: ${done.verificationNoteFa}`);
      }
      insertAuditLogRow(db, {
        businessId: actor.businessId,
        userId: actor.userId,
        userName: actor.name,
        userRole: actor.role,
        action: 'تأیید مأموریت AI',
        targetType: 'ai_mission',
        targetId: mission.id,
        summary: `«${mission.title}»: ${done.createdEntity?.label ?? done.summaryFa}`,
        afterJson: JSON.stringify({ createdEntity: done.createdEntity ?? null }),
      });
      return { mission: readMission(), statusMessage: done.summaryFa };
    }

    const nowIso = new Date().toISOString();
    const nextSteps = [
      ...mission.executedSteps,
      { label: 'رد انسانی', status: 'failed' as const, atIso: nowIso, note: reason },
    ];
    db.prepare(
      `UPDATE ai_missions
       SET status = 'cancelled', requires_approval = 0, executed_steps_json = ?,
           command_state = CASE WHEN command_state IS NULL THEN NULL ELSE 'cancelled' END,
           error_details = ?, completed_at_iso = ?, updated_at_iso = ?
       WHERE id = ? AND business_id = ?`
    ).run(
      JSON.stringify(nextSteps),
      reason,
      nowIso,
      nowIso,
      mission.id,
      actor.businessId
    );
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'رد مأموریت AI',
      targetType: 'ai_mission',
      targetId: mission.id,
      summary: `«${mission.title}»: ${reason}`,
    });
    return { mission: readMission(), statusMessage: 'این کار انجام نمی‌شود و از فهرست انتظار بیرون رفت.' };
  });
}

export function listNotifications(db: DatabaseSync, actor: LifecycleActor): WorkNotification[] {
  const rows = db
    .prepare(
      `SELECT n.*,
              CASE WHEN n.user_id IS NULL THEN COALESCE(r.is_read, 0) ELSE n.is_read END AS effective_is_read,
              CASE WHEN n.user_id IS NULL THEN r.read_at_iso ELSE n.read_at_iso END AS effective_read_at_iso
       FROM work_notifications AS n
       LEFT JOIN work_notification_reads AS r
         ON r.notification_id = n.id
        AND r.business_id = n.business_id
        AND r.user_id = ?
       WHERE n.business_id = ? AND (n.user_id IS NULL OR n.user_id = ?)
       ORDER BY n.created_at_iso DESC LIMIT 120`
    )
    .all(actor.userId, actor.businessId, actor.userId) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    businessId: String(r.business_id),
    userId: r.user_id ? String(r.user_id) : undefined,
    category: String(r.category) as WorkNotification['category'],
    severity: String(r.severity) as WorkNotification['severity'],
    title: String(r.title),
    body: String(r.body),
    entityType: r.entity_type ? String(r.entity_type) : undefined,
    entityId: r.entity_id ? String(r.entity_id) : undefined,
    dedupeKey: String(r.dedupe_key),
    isRead: Number(r.effective_is_read) === 1,
    createdAtIso: String(r.created_at_iso),
    readAtIso: r.effective_read_at_iso ? String(r.effective_read_at_iso) : undefined,
  }));
}

export function markNotificationReadTx(db: DatabaseSync, actor: LifecycleActor, notificationId: string): void {
  const notification = db
    .prepare('SELECT user_id FROM work_notifications WHERE id = ? AND business_id = ?')
    .get(notificationId, actor.businessId) as { user_id: string | null } | undefined;
  if (!notification || (notification.user_id !== null && notification.user_id !== actor.userId)) {
    throw new HttpServiceError(404, 'اعلان یافت نشد.');
  }

  const nowIso = new Date().toISOString();
  if (notification.user_id === null) {
    db.prepare(
      `INSERT INTO work_notification_reads (
         notification_id, business_id, user_id, is_read, read_at_iso, created_at_iso
       ) VALUES (?, ?, ?, 1, ?, ?)
       ON CONFLICT(notification_id, user_id)
       DO UPDATE SET is_read = 1, read_at_iso = excluded.read_at_iso`
    ).run(notificationId, actor.businessId, actor.userId, nowIso, nowIso);
    return;
  }

  const res = db
    .prepare(
      `UPDATE work_notifications SET is_read = 1, read_at_iso = ?
       WHERE id = ? AND business_id = ? AND user_id = ?`
    )
    .run(nowIso, notificationId, actor.businessId, actor.userId);
  if (Number(res.changes) === 0) {
    throw new HttpServiceError(404, 'اعلان یافت نشد.');
  }
}

export function markAllNotificationsReadTx(db: DatabaseSync, actor: LifecycleActor): number {
  const nowIso = new Date().toISOString();
  const targeted = db
    .prepare(
      `UPDATE work_notifications SET is_read = 1, read_at_iso = ?
       WHERE business_id = ? AND user_id = ? AND is_read = 0`
    )
    .run(nowIso, actor.businessId, actor.userId);

  const broadcasts = db
    .prepare('SELECT id FROM work_notifications WHERE business_id = ? AND user_id IS NULL')
    .all(actor.businessId) as Array<{ id: string }>;
  const saveReceipt = db.prepare(
    `INSERT INTO work_notification_reads (
       notification_id, business_id, user_id, is_read, read_at_iso, created_at_iso
     ) VALUES (?, ?, ?, 1, ?, ?)
     ON CONFLICT(notification_id, user_id)
     DO UPDATE SET is_read = 1, read_at_iso = excluded.read_at_iso
     WHERE work_notification_reads.is_read = 0`
  );
  let broadcastUpdated = 0;
  for (const notification of broadcasts) {
    const result = saveReceipt.run(
      notification.id,
      actor.businessId,
      actor.userId,
      nowIso,
      nowIso
    );
    broadcastUpdated += Number(result.changes ?? 0);
  }

  return Number(targeted.changes ?? 0) + broadcastUpdated;
}

export function listWorkActivity(
  db: DatabaseSync,
  actor: LifecycleActor,
  limit = 80,
  ctx?: InboxReadCtx
): WorkActivityEvent[] {
  const { auth } = ctx ?? getEffectiveRoleId(db, actor);
  const wanted = Math.min(200, Math.max(10, limit));
  const rows = db
    .prepare('SELECT * FROM audit_logs WHERE business_id = ? ORDER BY timestamp_iso DESC LIMIT ?')
    // Everyone but the owner is filtered below, so read further back to still fill their list.
    .all(actor.businessId, auth.isOwnerOrAdmin ? wanted : 1000) as Array<{
    id: string;
    user_id: string;
    user_name: string;
    user_role: UserRole;
    actor_type?: 'human' | 'ai' | 'system';
    action: string;
    target_type: string;
    target_id: string;
    summary: string;
    timestamp_iso: string;
  }>;

  return rows
    .filter((r) =>
      canSeeAuditEntry(auth, { userId: r.user_id, targetType: r.target_type, action: r.action, summary: r.summary })
    )
    .slice(0, wanted)
    .map((r) => ({
      id: r.id,
      actorId: r.user_id,
      actorName: r.user_name,
      actorRole: r.user_role,
      actorType: r.actor_type ?? 'human',
      eventType: r.action,
      entityType: r.target_type,
      entityId: r.target_id,
      description: humanizeAuditText(r.summary),
      scope: r.target_type,
      timestampIso: r.timestamp_iso,
      sourceRef: `${r.target_type}:${r.target_id}`,
    }));
}

/**
 * Unified Work Center Aggregation Read Model.
 * Pulls live items from canonical domain tables without duplicating ownership.
 * Each source is isolated with try/catch for partial-failure resilience.
 */
export function getWorkCenterInbox(
  db: DatabaseSync,
  actor: LifecycleActor,
  options: {
    view?: InboxViewFilter;
    kind?: InboxItemKind | 'all';
    priority?: WorkPriority | 'all';
    search?: string;
    page?: number;
    pageSize?: number;
    failSourceForTest?: InboxItemKind;
  } = {}
): WorkCenterInboxResponse {
  const { roleId, policy, auth } = getEffectiveRoleId(db, actor);
  const nowDate = new Date();
  const withinShift = policy ? isWithinShiftWindow(policy.shift, nowDate) : true;
  const shiftLabel = policy
    ? `${policy.shift.startTime} – ${policy.shift.endTime} (${policy.shift.timezone})`
    : 'Asia/Tehran';

  const sourceErrors: Array<{ source: string; message: string }> = [];
  const allItems: WorkCenterInboxItem[] = [];

  const usersMap = getUsersMap(db, actor.businessId);
  const warehousesMap = getWarehousesMap(db, actor.businessId);
  const podsMap = getPodsMap(db, actor.businessId);
  const memberPodIds = getActorMemberPodIds(podsMap, actor.userId);
  const readCtx: InboxReadCtx = { roleId, policy, auth, usersMap, podsMap };

  let tasks: WorkTask[] = [];
  let approvals: WorkApprovalItem[] = [];
  let handoffs: EnhancedPodHandoff[] = [];
  let missions: AiMission[] = [];
  let notifications: WorkNotification[] = [];
  let activities: WorkActivityEvent[] = [];

  const safeLoad = <T>(source: InboxItemKind, labelFa: string, fn: () => T, fallback: T): T => {
    try {
      if (options.failSourceForTest === source) {
        throw new Error(`خطای شبیه‌سازی‌شده در منبع ${labelFa}`);
      }
      return fn();
    } catch (err) {
      sourceErrors.push({
        source,
        message: err instanceof Error ? err.message : `خطا در خواندن ${labelFa}`,
      });
      return fallback;
    }
  };

  tasks = safeLoad('task', 'وظایف', () => listWorkTasks(db, actor, readCtx), []);
  approvals = safeLoad('approval', 'تأییدها', () => listWorkApprovals(db, actor, readCtx), []);
  handoffs = safeLoad('handoff', 'تحویل‌های کار', () => listEnhancedHandoffs(db, actor, readCtx), []);
  missions = safeLoad('ai_mission', 'مأموریت‌های AI', () => listAiMissions(db, actor, readCtx), []);
  notifications = safeLoad('notification', 'اعلان‌ها', () => listNotifications(db, actor), []);
  activities = safeLoad('activity', 'تاریخچه فعالیت', () => listWorkActivity(db, actor, 50, readCtx), []);

  for (const t of tasks) {
    const sla = computeSlaInfo({
      dueDateIso: t.dueDateIso,
      createdAtIso: t.createdAtIso,
      isCompleted: t.status === 'completed' || t.status === 'cancelled',
      policy,
      nowDate,
    });
    const assignedToMe = t.assigneeId === actor.userId;
    const { score, reasonFa } = scorePriority({
      priority: t.priority,
      sla,
      sensitive: t.sensitive,
      assignedToMe,
    });
    allItems.push({
      id: `task:${t.id}`,
      kind: 'task',
      sourceModule: 'TaskService',
      sourceRecordId: t.id,
      title: t.title,
      shortDescription: t.description || t.relatedDocLabel || 'وظیفه عملیاتی ثبت‌شده',
      currentOwnerName: t.assigneeName || 'تخصیص‌نیافته',
      senderName: t.creatorName,
      priority: t.priority,
      priorityScore: score,
      priorityReasonFa: reasonFa,
      dueDateIso: t.dueDateIso,
      createdAtIso: t.createdAtIso,
      statusLabelFa: taskStatusLabel(t),
      statusKey: t.status,
      needsAction: !isOver(t.status) && (assignedToMe || !t.assigneeId),
      allowedActions: taskActionsFor(t, actor, roleId, policy, memberPodIds),
      sensitivity: t.sensitive ? 'high' : 'normal',
      orgScope: t.scopeWarehouseId
        ? warehousesMap.get(t.scopeWarehouseId)?.name ?? t.scopeWarehouseId
        : t.podName ?? 'سازمان',
      sla,
      task: t,
    });
  }

  for (const a of approvals) {
    const sla = computeSlaInfo({
      dueDateIso: a.dueDateIso,
      createdAtIso: a.createdAtIso,
      isCompleted: false,
      policy,
      nowDate,
    });
    const { score, reasonFa } = scorePriority({
      priority: a.priority,
      sla,
      sensitive: a.domainKind === 'payroll_run' || a.isSelfApprovalBlocked,
      amountRial: a.amountRial,
      hasDiscrepancy: a.hasDiscrepancy,
      assignedToMe: a.canApprove,
    });
    allItems.push({
      id: `approval:${a.id}`,
      kind: 'approval',
      sourceModule: a.domainKind,
      sourceRecordId: a.entityId,
      title: a.title,
      shortDescription: a.subtitle,
      currentOwnerName: actor.name,
      senderName: a.requesterName,
      priority: a.priority,
      priorityScore: score + 10,
      priorityReasonFa: reasonFa,
      dueDateIso: a.dueDateIso,
      createdAtIso: a.createdAtIso,
      statusLabelFa: a.canApprove ? 'در انتظار تأیید' : 'نیازمند اختیار بالاتر',
      statusKey: a.documentStage,
      needsAction: a.canApprove,
      allowedActions:
        a.canApprove || a.canReject || a.canRequestChanges
          ? [
              ...(a.canApprove ? ['approve'] : []),
              ...(a.canReject ? ['reject'] : []),
              ...(a.canRequestChanges ? ['request_changes'] : []),
            ]
          : ['view_only'],
      sensitivity: a.domainKind === 'payroll_run' ? 'restricted' : a.amountRial && a.amountRial >= 50_000_000 ? 'high' : 'normal',
      orgScope: a.scopeWarehouseId ? warehousesMap.get(a.scopeWarehouseId)?.name ?? a.scopeWarehouseId : 'مالی / مدیریت',
      sla,
      approval: a,
    });
  }

  for (const h of handoffs) {
    const isCompleted = h.actionState === 'completed' || h.actionState === 'cancelled' || h.stage === 'posted';
    const sla = computeSlaInfo({
      dueDateIso: h.dueDateIso,
      createdAtIso: h.createdAtIso,
      isCompleted,
      policy,
      nowDate,
    });
    const assignedToMe = h.assignedToUserId === actor.userId;
    const { score, reasonFa } = scorePriority({
      priority: h.priority,
      sla,
      amountRial: h.amountRial,
      hasDiscrepancy: h.actionState === 'rejected' || h.lowConfidenceFields.length > 0,
      assignedToMe,
    });
    allItems.push({
      id: `handoff:${h.id}`,
      kind: 'handoff',
      sourceModule: 'WorkPodHandoff',
      sourceRecordId: h.id,
      title: h.titleFa,
      shortDescription: `${h.podName} · ${h.creatorName} ← ${h.assigneeName ?? 'اعضای گروه'}`,
      currentOwnerName: h.assigneeName ?? 'اعضای گروه',
      senderName: h.creatorName,
      priority: h.priority,
      priorityScore: score,
      priorityReasonFa: reasonFa,
      dueDateIso: h.dueDateIso,
      createdAtIso: h.createdAtIso,
      statusLabelFa: HANDOFF_STATE_LABEL_FA[h.actionState],
      statusKey: h.actionState,
      needsAction: !isCompleted && (assignedToMe || h.actionState === 'rejected'),
      allowedActions: isCompleted ? [] : ['accept', 'reject', 'reassign', 'return', 'complete'],
      sensitivity: h.amountRial && h.amountRial >= 50_000_000 ? 'high' : 'normal',
      orgScope: h.podName,
      sla,
      handoff: h,
    });
  }

  for (const m of missions) {
    const isCompleted = m.status === 'completed' || m.status === 'cancelled';
    const sla = computeSlaInfo({
      createdAtIso: m.startedAtIso,
      isCompleted,
      policy,
      nowDate,
    });
    const { score, reasonFa } = scorePriority({
      priority: m.status === 'failed' ? 'high' : m.status === 'waiting_approval' ? 'high' : 'low',
      sla,
      hasDiscrepancy: m.status === 'failed',
      sensitive: m.requiresApproval,
    });
    allItems.push({
      id: `mission:${m.id}`,
      kind: 'ai_mission',
      sourceModule: 'AiMissionLog',
      sourceRecordId: m.id,
      title: m.title,
      shortDescription: m.goal,
      currentOwnerName: m.agentName,
      senderName: m.initiatedByName,
      priority: m.status === 'failed' || m.status === 'waiting_approval' ? 'high' : 'low',
      priorityScore: score,
      priorityReasonFa: m.status === 'failed' ? 'خطا در اجرای مأموریت AI · قابل تلاش مجدد' : reasonFa,
      createdAtIso: m.startedAtIso,
      statusLabelFa: missionStatusLabelFa(m),
      statusKey: m.status,
      needsAction: m.status === 'failed' || m.status === 'waiting_approval',
      allowedActions: [
        ...(m.sourceAutomationId ? ['retry'] : []),
        // The same people the command itself lets run it: whoever asked for it, or the manager.
        ...(m.status === 'waiting_approval' && m.canExecute && isPrivilegedRole(roleId) && (roleId === 'admin' || m.initiatedByUserId === actor.userId)
          ? ['approve']
          : []),
        ...(m.status === 'waiting_approval' && isPrivilegedRole(roleId) ? ['reject'] : []),
      ],
      sensitivity: m.requiresApproval ? 'high' : 'normal',
      orgScope: 'نیروی کار هوشمند',
      sla,
      mission: m,
    });
  }

  for (const n of notifications) {
    allItems.push({
      id: `notification:${n.id}`,
      kind: 'notification',
      sourceModule: 'NotificationService',
      sourceRecordId: n.id,
      title: n.title,
      shortDescription: n.body,
      currentOwnerName: actor.name,
      senderName: 'سیستم بریس',
      priority: n.severity === 'critical' ? 'critical' : n.severity === 'warning' ? 'high' : 'low',
      priorityScore: n.isRead ? 5 : n.severity === 'critical' ? 60 : n.severity === 'warning' ? 40 : 15,
      priorityReasonFa: n.isRead ? 'اعلان خوانده‌شده (اطلاع‌رسانی)' : 'اعلان خوانده‌نشده (فقط اطلاع‌رسانی، نه وظیفه)',
      createdAtIso: n.createdAtIso,
      statusLabelFa: n.isRead ? 'خوانده‌شده' : 'جدید',
      statusKey: n.isRead ? 'read' : 'unread',
      needsAction: false, // Notifications are NEVER automatically treated as tasks or approvals
      allowedActions: n.isRead ? [] : ['mark_read'],
      sensitivity: n.severity === 'critical' ? 'high' : 'normal',
      orgScope: n.category,
      sla: { status: 'none', labelFa: 'اطلاع‌رسانی', isEstimate: false, timezone: 'Asia/Tehran' },
      notification: n,
    });
  }

  for (const ev of activities) {
    allItems.push({
      id: `activity:${ev.id}`,
      kind: 'activity',
      sourceModule: 'AuditLog',
      sourceRecordId: ev.entityId,
      title: ev.eventType,
      shortDescription: ev.description,
      currentOwnerName: ev.actorName,
      senderName: ev.actorName,
      priority: 'low',
      priorityScore: 1,
      priorityReasonFa: 'رویداد تاریخی تغییرناپذیر',
      createdAtIso: ev.timestampIso,
      statusLabelFa: 'ثبت‌شده',
      statusKey: 'logged',
      needsAction: false,
      allowedActions: [],
      sensitivity: 'normal',
      orgScope: ev.scope,
      sla: { status: 'completed', labelFa: 'ثبت‌شده', isEstimate: false, timezone: 'Asia/Tehran' },
      activity: ev,
    });
  }

  // Workload intelligence across visible users
  const workload: WorkloadEntry[] = [];
  for (const [uid, u] of usersMap) {
    const activeTasks = tasks.filter(
      (t) => t.assigneeId === uid && t.status !== 'completed' && t.status !== 'cancelled'
    ).length;
    const openHandoffs = handoffs.filter(
      (h) => h.assignedToUserId === uid && h.actionState !== 'completed' && h.actionState !== 'cancelled'
    ).length;
    const overdueCount = tasks.filter((t) => {
      if (t.assigneeId !== uid || t.status === 'completed' || t.status === 'cancelled') return false;
      const sla = computeSlaInfo({ dueDateIso: t.dueDateIso, createdAtIso: t.createdAtIso, isCompleted: false, policy, nowDate });
      return sla.status === 'overdue';
    }).length;
    if (isPrivilegedRole(roleId) || uid === actor.userId) {
      workload.push({
        userId: uid,
        userName: u.name,
        role: u.role,
        activeTasks,
        openHandoffs,
        pendingApprovals: uid === actor.userId ? approvals.filter((a) => a.canApprove).length : 0,
        overdueCount,
      });
    }
  }

  // Counts (actionable inbox excludes pure historical activity & read notifications from "All")
  const primaryPool = allItems.filter((i) => i.kind !== 'activity' && i.kind !== 'notification');
  const counts: WorkCenterCounts = {
    all: primaryPool.length,
    needsAction: primaryPool.filter((i) => i.needsAction).length,
    priority: primaryPool.filter((i) => i.priority === 'critical' || i.priority === 'high').length,
    dueToday: primaryPool.filter((i) => i.sla.status === 'due_today').length,
    overdue: primaryPool.filter((i) => i.sla.status === 'overdue').length,
    waiting: primaryPool.filter((i) => i.statusKey === 'waiting' || i.statusKey === 'blocked' || i.statusKey === 'waiting_approval').length,
    completed: primaryPool.filter((i) => i.statusKey === 'completed' || i.statusKey === 'cancelled').length,
    tasks: tasks.length,
    approvals: approvals.length,
    handoffs: handoffs.length,
    missions: missions.length,
    activity: activities.length,
    notificationsUnread: notifications.filter((n) => !n.isRead).length,
  };

  // Apply backend-validated filters
  const kindFilter = options.kind && options.kind !== 'all' ? options.kind : undefined;
  let filtered = kindFilter ? allItems.filter((i) => i.kind === kindFilter) : primaryPool;

  const view = options.view ?? 'all';
  if (!kindFilter) {
    if (view === 'needs_action') filtered = filtered.filter((i) => i.needsAction);
    else if (view === 'priority') filtered = filtered.filter((i) => i.priority === 'critical' || i.priority === 'high');
    else if (view === 'due_today') filtered = filtered.filter((i) => i.sla.status === 'due_today');
    else if (view === 'overdue') filtered = filtered.filter((i) => i.sla.status === 'overdue');
    else if (view === 'waiting') {
      filtered = filtered.filter(
        (i) => i.statusKey === 'waiting' || i.statusKey === 'blocked' || i.statusKey === 'waiting_approval'
      );
    } else if (view === 'completed') {
      filtered = filtered.filter((i) => i.statusKey === 'completed' || i.statusKey === 'cancelled');
    }
  }

  if (options.priority && options.priority !== 'all') {
    filtered = filtered.filter((i) => i.priority === options.priority);
  }

  if (options.search && options.search.trim()) {
    const q = options.search.trim().toLowerCase();
    filtered = filtered.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.shortDescription.toLowerCase().includes(q) ||
        i.currentOwnerName.toLowerCase().includes(q) ||
        i.senderName.toLowerCase().includes(q) ||
        i.orgScope.toLowerCase().includes(q)
    );
  }

  // Deterministic sorting: priority score DESC, then newest first
  filtered.sort((a, b) => {
    if (kindFilter === 'activity' || kindFilter === 'notification') {
      return b.createdAtIso.localeCompare(a.createdAtIso);
    }
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return b.createdAtIso.localeCompare(a.createdAtIso);
  });

  const pageSize = Math.min(100, Math.max(5, Number(options.pageSize) || 25));
  const total = filtered.length;
  const maxPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(maxPage, Math.max(1, Number(options.page) || 1));
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  const workPods = Array.from(podsMap.values()).map((p) => ({
    ...p,
    openHandoffsCount: handoffs.filter(
      (h) => h.podId === p.id && h.actionState !== 'completed' && h.actionState !== 'cancelled'
    ).length,
  }));

  return {
    items,
    total,
    page,
    pageSize,
    counts,
    sourceErrors,
    workPods,
    users: Array.from(usersMap.values()),
    warehouses: Array.from(warehousesMap.values()),
    workload,
    generatedAtIso: nowDate.toISOString(),
    roleId,
    withinShift,
    shiftLabel,
  };
}
