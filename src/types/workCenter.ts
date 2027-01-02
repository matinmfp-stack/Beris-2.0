import type { LifecycleStage, PodHandoffItem, RoleId } from '../engine/osContracts.ts';
import type { UserRole } from '../engine/types.ts';

export type WorkTaskStatus =
  | 'open'
  | 'accepted'
  | 'in_progress'
  | 'blocked'
  | 'waiting'
  /** The one it was given to said no; it is back with whoever gave it. */
  | 'declined'
  /** The one doing it handed it back; it is back with whoever gave it. */
  | 'returned'
  | 'completed'
  | 'cancelled';

export type WorkPriority = 'critical' | 'high' | 'medium' | 'low';

export type HandoffActionState =
  | 'draft'
  | 'sent'
  | 'received'
  | 'accepted'
  | 'in_progress'
  | 'completed'
  | 'rejected'
  | 'reassigned'
  | 'returned'
  | 'cancelled';

export type AiMissionStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'paused'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type InboxItemKind =
  | 'task'
  | 'approval'
  | 'handoff'
  | 'ai_mission'
  | 'notification'
  | 'activity';

export type InboxViewFilter =
  | 'all'
  | 'needs_action'
  | 'priority'
  | 'due_today'
  | 'overdue'
  | 'waiting'
  | 'completed';

export type ApprovalDomainKind =
  | 'draft_invoice'
  | 'ocr_review'
  | 'pod_handoff'
  | 'payroll_run';

export interface HistoryEvent {
  atIso: string;
  actorId: string;
  actorName: string;
  action: string;
  fromState?: string;
  toState?: string;
  reason?: string;
}

export type TaskPersonRole = 'collaborator' | 'watcher';

/** Somebody on a task besides its holder: a collaborator helps do it, a watcher only follows it. */
export interface TaskPerson {
  userId: string;
  name: string;
  role: TaskPersonRole;
  addedById: string;
  addedByName: string;
  addedAtIso: string;
}

/** One piece of the work. Who ticked it and when is kept while it stays ticked. */
export interface TaskStep {
  id: string;
  title: string;
  done: boolean;
  addedById: string;
  addedByName: string;
  doneById?: string;
  doneByName?: string;
  doneAtIso?: string;
}

export interface WorkTask {
  id: string;
  businessId: string;
  title: string;
  description: string;
  creatorId: string;
  creatorName: string;
  assigneeId?: string;
  assigneeName?: string;
  /** Who put the task on the one doing it: the one it goes back to when it is refused or handed back. */
  givenById: string;
  givenByName: string;
  podId?: string;
  podName?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  relatedDocLabel?: string;
  /** The task is about a record this reader may not see; nothing of the record is given. */
  relatedHidden?: true;
  scopeWarehouseId?: string;
  priority: WorkPriority;
  sensitive: boolean;
  dueDateIso?: string;
  slaDueIso?: string;
  status: WorkTaskStatus;
  estimatedHours?: number;
  completedAtIso?: string;
  dependencyIds: string[];
  attachmentRefs: string[];
  comments: Array<{ id: string; actorId: string; actorName: string; body: string; createdAtIso: string }>;
  /** Collaborators and watchers. The holder is never among them. */
  people: TaskPerson[];
  steps: TaskStep[];
  history: HistoryEvent[];
  createdAtIso: string;
  updatedAtIso: string;
}

/** One task as its screen needs it: the task, and what the person looking may do on it as it stands. */
export interface TaskDetail {
  task: WorkTask;
  my: {
    /** How this person stands on the task, if they are on it. */
    as: 'holder' | TaskPersonRole | null;
    /** The states this person may move the task to. */
    actions: WorkTaskStatus[];
    mayGive: boolean;
    mayEdit: boolean;
    /** Add or take off collaborators and watchers. */
    maySetPeople: boolean;
    /** Become a watcher of the task oneself. */
    mayFollow: boolean;
    mayAddSteps: boolean;
    mayTickSteps: boolean;
    /** Rename or take out any step. A collaborator may still do so with a step they added. */
    mayShapeSteps: boolean;
  };
}

/** What the new-task sheet needs: who this person may hand a task to, and the groups they may put one in. */
export interface TaskSetup {
  /** The asker first, then the colleagues they have a tie to. */
  people: Array<{ userId: string; name: string; role: string }>;
  groups: Array<{ id: string; name: string }>;
}

export interface WorkNotification {
  id: string;
  businessId: string;
  userId?: string;
  category: 'system' | 'approval' | 'task' | 'handoff' | 'risk' | 'ai';
  severity: 'info' | 'warning' | 'critical';
  title: string;
  body: string;
  entityType?: string;
  entityId?: string;
  dedupeKey: string;
  isRead: boolean;
  createdAtIso: string;
  readAtIso?: string;
}

export interface AiMission {
  id: string;
  businessId: string;
  agentName: string;
  missionType: string;
  title: string;
  goal: string;
  initiatedByUserId: string;
  initiatedByName: string;
  authorizedScope: Record<string, unknown>;
  inputRefs: Array<{ type: string; id: string; label: string }>;
  plannedActions: string[];
  executedSteps: Array<{ label: string; status: 'done' | 'failed' | 'pending'; atIso?: string; note?: string }>;
  status: AiMissionStatus;
  requiresApproval: boolean;
  outputRefs: Array<{ type: string; id: string; label: string }>;
  errorDetails?: string;
  retryCount: number;
  aiUsage: { tokens?: number; provider: string };
  /** Confirming it makes something; without this it can only be set aside. */
  canExecute?: boolean;
  /** While it waits: what will be made, as the approver reads it. */
  preview?: { titleFa: string; rows: string[] };
  sourceAutomationId?: string;
  startedAtIso: string;
  completedAtIso?: string;
  updatedAtIso: string;
}

export interface EnhancedPodHandoff extends PodHandoffItem {
  podName: string;
  creatorName: string;
  assigneeName?: string;
  actionState: HandoffActionState;
  priority: WorkPriority;
  dueDateIso?: string;
  reasonText?: string;
  contextNote?: string;
  relatedTaskId?: string;
  relatedEntityType?: string;
  relatedEntityId?: string;
  history: HistoryEvent[];
  acceptedAtIso?: string;
  completedAtIso?: string;
  createdAtIso: string;
  updatedAtIso: string;
}

export interface WorkApprovalItem {
  id: string; // e.g. draft_invoice:inv_1
  domainKind: ApprovalDomainKind;
  entityId: string;
  title: string;
  subtitle: string;
  requesterId: string;
  requesterName: string;
  whyAssignedFa: string;
  amountRial?: number;
  impactSummaryFa: string;
  policyCompatible: boolean;
  policyNoteFa: string;
  hasDiscrepancy: boolean;
  /** Goods on the invoice that have no price: posting them needs a reason why they are free. */
  zeroPriceLines?: string[];
  /** A supplier's bill that differs from its order or receipt, with the rows as they stand on the bill. */
  purchaseDifference?: {
    notes: string[];
    acceptable: boolean;
    lines: Array<{ label: string; qty: number; unitPriceRial: number }>;
  };
  /** The invoice behind the request, so that it can be judged where it is decided. */
  document?: {
    lines: Array<{ label: string; qty: number; unit: string; unitPriceRial: number; netRial: number }>;
    lineDiscountRial: number;
    discountRial: number;
    taxRial: number;
    /** When it is to be paid; not when the decision is due. */
    paymentDueIso: string;
    warehouseName?: string;
  };
  onApproveEffectFa: string;
  onRejectEffectFa: string;
  canApprove: boolean;
  /** Whether the server would accept these decisions from this person now; the buttons follow them. */
  canReject: boolean;
  canRequestChanges: boolean;
  blockedReasonFa?: string;
  isSelfApprovalBlocked: boolean;
  requiresSecondApprover: boolean;
  documentStage: LifecycleStage | 'pending' | 'pending_approval' | 'accountant_review' | 'draft' | 'approved' | 'posted';
  scopeWarehouseId?: string;
  createdAtIso: string;
  dueDateIso?: string;
  priority: WorkPriority;
}

export interface WorkActivityEvent {
  id: string;
  actorId: string;
  actorName: string;
  actorRole: UserRole;
  actorType: 'human' | 'ai' | 'system';
  eventType: string;
  entityType: string;
  entityId: string;
  description: string;
  scope: string;
  timestampIso: string;
  sourceRef: string;
}

export interface SlaInfo {
  dueDateIso?: string;
  status: 'on_track' | 'due_today' | 'overdue' | 'off_hours_paused' | 'completed' | 'none';
  labelFa: string;
  remainingHours?: number;
  overdueHours?: number;
  waitingHours?: number;
  isEstimate: boolean;
  timezone: 'Asia/Tehran';
}

export interface WorkCenterInboxItem {
  id: string;
  kind: InboxItemKind;
  sourceModule: string;
  sourceRecordId: string;
  title: string;
  shortDescription: string;
  currentOwnerName: string;
  senderName: string;
  priority: WorkPriority;
  priorityScore: number;
  priorityReasonFa: string;
  dueDateIso?: string;
  createdAtIso: string;
  statusLabelFa: string;
  statusKey: string;
  needsAction: boolean;
  allowedActions: string[];
  sensitivity: 'normal' | 'high' | 'restricted';
  orgScope: string;
  sla: SlaInfo;
  task?: WorkTask;
  approval?: WorkApprovalItem;
  handoff?: EnhancedPodHandoff;
  mission?: AiMission;
  notification?: WorkNotification;
  activity?: WorkActivityEvent;
}

export interface WorkloadEntry {
  userId: string;
  userName: string;
  role: RoleId | string;
  activeTasks: number;
  openHandoffs: number;
  pendingApprovals: number;
  overdueCount: number;
}

export interface WorkCenterCounts {
  all: number;
  needsAction: number;
  priority: number;
  dueToday: number;
  overdue: number;
  waiting: number;
  completed: number;
  tasks: number;
  approvals: number;
  handoffs: number;
  missions: number;
  activity: number;
  notificationsUnread: number;
}

export interface WorkCenterInboxResponse {
  items: WorkCenterInboxItem[];
  total: number;
  page: number;
  pageSize: number;
  counts: WorkCenterCounts;
  sourceErrors: Array<{ source: string; message: string }>;
  workPods: Array<{ id: string; nameFa: string; memberUserIds: string[]; openHandoffsCount: number }>;
  users: Array<{ id: string; name: string; role: UserRole }>;
  warehouses: Array<{ id: string; name: string }>;
  workload: WorkloadEntry[];
  generatedAtIso: string;
  roleId: RoleId;
  withinShift: boolean;
  shiftLabel: string;
}
