import type { DatabaseSync } from 'node:sqlite';
import { statusLabelFa } from '../../src/engine/auditText.ts';
import { ACCOUNT_NAMES, assertJournalBalanced, createReversalJournal } from '../../src/engine/accounting.ts';
import { jalaliDateLabel, todayIsoDate } from '../../src/engine/jalali.ts';
import { formatToman } from '../../src/engine/money.ts';
import type {
  LifecycleStage,
  PayrollLine,
  PayrollRun,
  PodHandoffItem,
  RoleId,
  SourceTrace as DocumentSourceTrace,
  UserPolicy,
  WorkPod,
} from '../../src/engine/osContracts.ts';
import {
  buildOcrDocumentDraft,
  buildPodHandoffFromOcr,
  computePayrollRun,
  parsePayrollPeriod,
  PAYROLL_STATUS_FA,
  payrollHeldBack,
  payrollPeriodKey,
  payrollPeriodLabel,
  type ComputePayrollRunInput,
  createDefaultUserPolicy,
  deriveDefaultHandoffStateFromStage,
  deriveStageFromHandoffState,
  evaluateActionPolicy,

  isWithinShiftWindow,
  roleIdToUserRole,
  userRoleToRoleId,
} from '../../src/engine/policies.ts';

import type {
  EmployeeRecord,
  JournalEntry,
  OcrReviewItem,
  UserRole,
} from '../../src/engine/types.ts';
import { revokeAllUserSessions } from '../auth.ts';
import { insertAuditLogRow, loadUserPolicyRow } from '../db.ts';
import { assertActorPermission, enforceSegregationOfDuties, resolveActorAuth, sodAudit } from './actorAuthorization.ts';
import { HttpServiceError, insertJournalEntryRow, type LifecycleActor } from './invoiceLifecycleService.ts';
import { assertPostingDateOpen } from './periodLock.ts';
import { canSeeReviewItem } from './recordVisibility.ts';
import { runInTransaction } from './transaction.ts';
import { roleLabelFa } from '../../src/engine/auditText.ts';

export const ASSIGNABLE_ROLES: ReadonlySet<RoleId> = new Set<RoleId>([
  'admin',
  'accountant',
  'buyer',
  'warehouse',
  'sales',
  'hr',
  'medical_plugin',
]);

const VALID_STAGES = new Set<LifecycleStage>([
  'draft',
  'ocr_pending',
  'needs_review',
  'handed_off',
  'approved',
  'posted',
  'disputed',
  'reversed',
]);

const VALID_HANDOFF_KINDS = new Set<PodHandoffItem['kind']>([
  'purchase_invoice',
  'warehouse_receipt',
  'check_notice',
  'price_alert',
  'task',
]);

const PAYROLL_TRANSITIONS: Record<PayrollRun['status'], PayrollRun['status'][]> = {
  draft: ['accountant_review'],
  accountant_review: ['approved', 'draft'],
  approved: ['batch_paid'],
  batch_paid: ['posted'],
  // A list that is settled is taken back by reversePayrollRunTx, not by a step.
  posted: [],
  reversed: [],
};

/** Refuses to take the business away from its last active owner; only an owner could ever give it back. */
export function assertNotLastOwner(db: DatabaseSync, businessId: string, userId: string): void {
  const other = db
    .prepare(
      `SELECT 1 FROM users u
       LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
       WHERE u.business_id = ? AND u.id <> ? AND u.role = 'owner' AND COALESCE(p.active, 1) = 1`
    )
    .get(businessId, userId);
  if (!other) {
    throw new HttpServiceError(
      409,
      'این حساب تنها مالک فعال کسب‌وکار است. اول یک مالک دیگر تعیین کنید، بعد نقش یا وضعیت آن را تغییر دهید.'
    );
  }
}

/** The first active owner runs the business with full trust, so nobody else signs them out, demotes them or sets their password. */
export function assertNotFoundingOwner(db: DatabaseSync, actor: LifecycleActor, userId: string): void {
  if (userId === actor.userId) return;
  const founder = db
    .prepare(
      `SELECT u.id FROM users u
       LEFT JOIN user_policies p ON p.user_id = u.id AND p.business_id = u.business_id
       WHERE u.business_id = ? AND u.role = 'owner' AND COALESCE(p.active, 1) = 1
       ORDER BY u.created_at, u.rowid LIMIT 1`
    )
    .get(actor.businessId) as { id: string } | undefined;
  if (founder?.id === userId) {
    throw new HttpServiceError(403, 'این حساب مالک اصلی کسب‌وکار است؛ نقش، وضعیت و رمز آن را فقط خودش تغییر می‌دهد.');
  }
}

export function upsertUserPolicyTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  targetUserId: string,
  patch: Partial<UserPolicy>
): { policy: UserPolicy } {
  return runInTransaction(db, () => {
    const userRow = db
      .prepare('SELECT id, business_id, name, role FROM users WHERE id = ? AND business_id = ?')
      .get(targetUserId, actor.businessId) as
      | { id: string; business_id: string; name: string; role: UserRole }
      | undefined;

    if (!userRow) {
      throw new HttpServiceError(404, 'کاربر مورد نظر در این کسب‌وکار یافت نشد.');
    }

    const whIds = (
      db.prepare('SELECT id FROM warehouses WHERE business_id = ?').all(actor.businessId) as Array<{ id: string }>
    ).map((w) => w.id);

    const existing = loadUserPolicyRow(db, actor.businessId, targetUserId) ?? createDefaultUserPolicy(userRow, whIds);

    const nextRole: RoleId = patch.role && ASSIGNABLE_ROLES.has(patch.role) ? patch.role : existing.role;
    const nextShift = patch.shift
      ? {
          daysOfWeek: Array.isArray(patch.shift.daysOfWeek)
            ? patch.shift.daysOfWeek
                .map((d) => Math.trunc(Number(d)))
                .filter((d) => d >= 0 && d <= 6)
            : existing.shift.daysOfWeek,
          startTime:
            typeof patch.shift.startTime === 'string' && /^\d{2}:\d{2}$/.test(patch.shift.startTime)
              ? patch.shift.startTime
              : existing.shift.startTime,
          endTime:
            typeof patch.shift.endTime === 'string' && /^\d{2}:\d{2}$/.test(patch.shift.endTime)
              ? patch.shift.endTime
              : existing.shift.endTime,
          timezone: 'Asia/Tehran' as const,
        }
      : existing.shift;

    const approvalLimitRial =
      typeof patch.approvalLimitRial === 'number' &&
      Number.isSafeInteger(patch.approvalLimitRial) &&
      patch.approvalLimitRial >= 0
        ? patch.approvalLimitRial
        : existing.approvalLimitRial;

    const secondApproverRial =
      patch.requiresSecondApproverAboveRial === undefined
        ? existing.requiresSecondApproverAboveRial
        : patch.requiresSecondApproverAboveRial === null
          ? undefined
          : Math.max(0, Math.trunc(Number(patch.requiresSecondApproverAboveRial)));

    const commissionRatePct =
      patch.commissionRatePct === undefined
        ? existing.commissionRatePct
        : patch.commissionRatePct === null
          ? undefined
          : Math.max(0, Math.min(100, Number(patch.commissionRatePct)));

    const monthlyTargetRial =
      patch.monthlyTargetRial === undefined
        ? existing.monthlyTargetRial
        : patch.monthlyTargetRial === null
          ? undefined
          : Math.max(0, Math.trunc(Number(patch.monthlyTargetRial)));

    const nextPolicy: UserPolicy = {
      userId: userRow.id,
      fullName: typeof patch.fullName === 'string' && patch.fullName.trim() ? patch.fullName.trim() : userRow.name,
      role: nextRole,
      active: typeof patch.active === 'boolean' ? patch.active : existing.active,
      shift: nextShift,
      approvalLimitRial,
      allowedWarehouseIds: Array.isArray(patch.allowedWarehouseIds)
        ? patch.allowedWarehouseIds.map((x) => String(x)).filter(Boolean)
        : existing.allowedWarehouseIds,
      allowedCustomerGroupIds: Array.isArray(patch.allowedCustomerGroupIds)
        ? patch.allowedCustomerGroupIds.map((x) => String(x)).filter(Boolean)
        : existing.allowedCustomerGroupIds,
      commissionRatePct,
      monthlyTargetRial,
      canOverrideAfterHours:
        typeof patch.canOverrideAfterHours === 'boolean'
          ? patch.canOverrideAfterHours
          : existing.canOverrideAfterHours,
      requiresSecondApproverAboveRial: secondApproverRial,
      canAccessPayroll:
        nextRole === 'admin' || nextRole === 'hr'
          ? true
          : typeof patch.canAccessPayroll === 'boolean'
            ? patch.canAccessPayroll
            : existing.canAccessPayroll === true,
    };

    if (userRow.role === 'owner' && existing.active && (nextPolicy.role !== 'admin' || !nextPolicy.active)) {
      assertNotFoundingOwner(db, actor, userRow.id);
      assertNotLastOwner(db, actor.businessId, userRow.id);
    }

    const nowIso = new Date().toISOString();
    db.prepare(
      `INSERT INTO user_policies (
        user_id, business_id, full_name, role, active, shift_json,
        approval_limit_rial, allowed_warehouse_ids_json, allowed_customer_group_ids_json,
        commission_rate_pct, monthly_target_rial, can_override_after_hours,
        requires_second_approver_above_rial, can_access_payroll, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(business_id, user_id) DO UPDATE SET
        full_name = excluded.full_name,
        role = excluded.role,
        active = excluded.active,
        shift_json = excluded.shift_json,
        approval_limit_rial = excluded.approval_limit_rial,
        allowed_warehouse_ids_json = excluded.allowed_warehouse_ids_json,
        allowed_customer_group_ids_json = excluded.allowed_customer_group_ids_json,
        commission_rate_pct = excluded.commission_rate_pct,
        monthly_target_rial = excluded.monthly_target_rial,
        can_override_after_hours = excluded.can_override_after_hours,
        requires_second_approver_above_rial = excluded.requires_second_approver_above_rial,
        can_access_payroll = excluded.can_access_payroll,
        updated_at = excluded.updated_at`
    ).run(
      nextPolicy.userId,
      actor.businessId,
      nextPolicy.fullName,
      nextPolicy.role,
      nextPolicy.active ? 1 : 0,
      JSON.stringify(nextPolicy.shift),
      nextPolicy.approvalLimitRial,
      JSON.stringify(nextPolicy.allowedWarehouseIds),
      JSON.stringify(nextPolicy.allowedCustomerGroupIds),
      nextPolicy.commissionRatePct ?? null,
      nextPolicy.monthlyTargetRial ?? null,
      nextPolicy.canOverrideAfterHours ? 1 : 0,
      nextPolicy.requiresSecondApproverAboveRial ?? null,
      nextPolicy.canAccessPayroll ? 1 : 0,
      nowIso
    );

    const mappedUserRole = roleIdToUserRole(nextPolicy.role);
    const roleChanged = mappedUserRole !== userRow.role || nextPolicy.role !== existing.role;
    const deactivated = existing.active && !nextPolicy.active;
    const payrollRevoked = existing.canAccessPayroll === true && !nextPolicy.canAccessPayroll;
    if (mappedUserRole !== userRow.role || nextPolicy.fullName !== userRow.name) {
      db.prepare('UPDATE users SET role = ?, name = ? WHERE id = ? AND business_id = ?').run(
        mappedUserRole,
        nextPolicy.fullName,
        userRow.id,
        actor.businessId
      );
    }
    if (roleChanged || deactivated || payrollRevoked) {
      revokeAllUserSessions(db, userRow.id, actor.businessId);
    }

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'به‌روزرسانی سیاست دسترسی کاربر',
      targetType: 'user_policy',
      targetId: nextPolicy.userId,
      summary: `تنظیم سیاست «${nextPolicy.fullName}» (نقش: ${roleLabelFa(nextPolicy.role)}، سقف: ${formatToman(nextPolicy.approvalLimitRial)})`,
      beforeJson: JSON.stringify(existing),
      afterJson: JSON.stringify(nextPolicy),
    });

    return { policy: nextPolicy };
  });
}

export function createWorkPodTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    nameFa: string;
    memberUserIds?: string[];
    allowedKinds?: PodHandoffItem['kind'][];
    autoDraftForTargetRole?: boolean;
  }
): { pod: WorkPod } {
  return runInTransaction(db, () => {
    const cleanName = String(params.nameFa || '').trim();
    if (cleanName.length < 2) {
      throw new HttpServiceError(400, 'نام غرفه کاری حداقل باید ۲ کاراکتر باشد.');
    }
    const memberUserIds =
      Array.isArray(params.memberUserIds) && params.memberUserIds.length > 0
        ? Array.from(new Set(params.memberUserIds.map(String).filter(Boolean)))
        : [actor.userId];
    const allowedKinds =
      Array.isArray(params.allowedKinds) && params.allowedKinds.length > 0
        ? params.allowedKinds.filter((k): k is PodHandoffItem['kind'] => VALID_HANDOFF_KINDS.has(k))
        : (['purchase_invoice', 'warehouse_receipt', 'check_notice', 'price_alert', 'task'] as PodHandoffItem['kind'][]);
    const autoDraft = params.autoDraftForTargetRole !== false;

    const id = `pod_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO work_pods (
        id, business_id, name_fa, member_user_ids_json, allowed_kinds_json,
        auto_draft_for_target_role, pinned_notes_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?)`
    ).run(
      id,
      actor.businessId,
      cleanName.slice(0, 80),
      JSON.stringify(memberUserIds),
      JSON.stringify(allowedKinds),
      autoDraft ? 1 : 0,
      nowIso,
      nowIso
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ایجاد غرفه همکاری',
      targetType: 'work_pod',
      targetId: id,
      summary: `غرفه «${cleanName}» ساخته شد`,
    });

    return {
      pod: {
        id,
        nameFa: cleanName,
        memberUserIds,
        allowedKinds,
        autoDraftForTargetRole: autoDraft,
        pinnedNotes: [],
        items: [],
      },
    };
  });
}

export function createPodHandoffTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    podId: string;
    kind: PodHandoffItem['kind'];
    titleFa: string;
    assignedToUserId?: string;
    amountRial?: number;
    lowConfidenceFields?: string[];
    sourceId?: string;
    sourceType?: DocumentSourceTrace['sourceType'];
  }
): { item: PodHandoffItem } {
  return runInTransaction(db, () => {
    const pod = db
      .prepare('SELECT id, name_fa, member_user_ids_json FROM work_pods WHERE id = ? AND business_id = ?')
      .get(params.podId, actor.businessId) as
      | { id: string; name_fa: string; member_user_ids_json: string }
      | undefined;
    if (!pod) {
      throw new HttpServiceError(404, 'غرفه کاری یافت نشد.');
    }

    const actorPolicy = loadUserPolicyRow(db, actor.businessId, actor.userId);
    if (actorPolicy && !actorPolicy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }
    const actorRoleId = actorPolicy?.role ?? userRoleToRoleId(actor.role);
    const members = JSON.parse(pod.member_user_ids_json) as string[];
    if (actorRoleId !== 'admin' && actorRoleId !== 'accountant' && !members.includes(actor.userId)) {
      throw new HttpServiceError(403, 'شما عضو این غرفه همکاری نیستید.');
    }

    const titleFa = String(params.titleFa || '').trim();
    if (titleFa.length < 2) {
      throw new HttpServiceError(400, 'عنوان ارجاع بین‌نقشی الزامی است.');
    }
    if (!VALID_HANDOFF_KINDS.has(params.kind)) {
      throw new HttpServiceError(400, 'نوع ارجاع معتبر نیست.');
    }

    const assignedToUserId =
      typeof params.assignedToUserId === 'string' && params.assignedToUserId.trim()
        ? params.assignedToUserId.trim()
        : undefined;
    if (assignedToUserId) {
      const targetUser = db
        .prepare('SELECT id FROM users WHERE id = ? AND business_id = ?')
        .get(assignedToUserId, actor.businessId);
      if (!targetUser) {
        throw new HttpServiceError(400, 'کاربر مقصد در این کسب‌وکار یافت نشد.');
      }
    }

    // A handoff always starts as sent; the people it concerns move it from there.
    const canonicalState = deriveDefaultHandoffStateFromStage('handed_off');
    const stage: LifecycleStage = deriveStageFromHandoffState(canonicalState);
    const amountRial =
      typeof params.amountRial === 'number' && Number.isSafeInteger(params.amountRial) && params.amountRial >= 0
        ? params.amountRial
        : undefined;
    const lowConfidenceFields = Array.isArray(params.lowConfidenceFields)
      ? params.lowConfidenceFields.map(String).filter(Boolean)
      : [];

    const id = `hoff_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const nowIso = new Date().toISOString();
    const todayJalali = jalaliDateLabel(todayIsoDate());
    const trace: DocumentSourceTrace = {
      sourceType: params.sourceType ?? 'pod_handoff',
      sourceId: params.sourceId ?? id,
      confidence: 1,
      extractedAtJalali: todayJalali,
      editedByUserId: actor.userId,
    };

    const initialHistory = [
      {
        atIso: nowIso,
        actorId: actor.userId,
        actorName: actor.name,
        action: 'ایجاد تحویل کار',
        toState: canonicalState,
      },
    ];

    db.prepare(
      `INSERT INTO pod_handoff_items (
        id, pod_id, business_id, kind, title_fa, stage, action_state, status_history_json,
        created_by_user_id, assigned_to_user_id,
        amount_rial, trace_json, low_confidence_fields_json, created_at_jalali, updated_at_jalali, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      pod.id,
      actor.businessId,
      params.kind,
      titleFa.slice(0, 140),
      stage,
      canonicalState,
      JSON.stringify(initialHistory),
      actor.userId,
      assignedToUserId ?? null,
      amountRial ?? null,
      JSON.stringify(trace),
      JSON.stringify(lowConfidenceFields),
      todayJalali,
      todayJalali,
      nowIso,
      nowIso
    );

    db.prepare('UPDATE work_pods SET updated_at = ? WHERE id = ? AND business_id = ?').run(
      nowIso,
      pod.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ارجاع کار در غرفه همکاری',
      targetType: 'pod_handoff',
      targetId: id,
      summary: `ارجاع «${titleFa}» در «${pod.name_fa}»`,
    });

    return {
      item: {
        id,
        podId: pod.id,
        kind: params.kind,
        titleFa,
        stage,
        createdByUserId: actor.userId,
        assignedToUserId,
        amountRial,
        trace,
        lowConfidenceFields,
        createdAtJalali: todayJalali,
        updatedAtJalali: todayJalali,
      },
    };
  });
}

const HANDOFF_STAGE_TRANSITIONS: Record<LifecycleStage, LifecycleStage[]> = {
  draft: ['ocr_pending', 'needs_review', 'handed_off', 'reversed'],
  ocr_pending: ['needs_review', 'handed_off', 'reversed'],
  needs_review: ['handed_off', 'approved', 'disputed', 'reversed'],
  handed_off: ['approved', 'needs_review', 'disputed', 'reversed'],
  approved: ['posted', 'needs_review', 'disputed'],
  posted: [],
  disputed: ['needs_review', 'handed_off', 'reversed'],
  reversed: [],
};

/**
 * Legacy internal helper retained strictly for controlled server-side transitions.
 * Public route PATCH /api/os/handoffs/:itemId/stage is deprecated (410 Gone);
 * use actOnHandoffTx via POST /api/work-center/handoffs/:id/:op instead.
 */
export function transitionHandoffStageTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { itemId: string; nextStage: LifecycleStage }
): { item: PodHandoffItem } {
  return runInTransaction(db, () => {
    if (!VALID_STAGES.has(params.nextStage)) {
      throw new HttpServiceError(400, 'وضعیت چرخه کار معتبر نیست.');
    }

    const actorPolicy = loadUserPolicyRow(db, actor.businessId, actor.userId);
    if (actorPolicy && !actorPolicy.active) {
      throw new HttpServiceError(403, 'حساب کاربری غیرفعال است.');
    }
    const actorRoleId = actorPolicy?.role ?? userRoleToRoleId(actor.role);

    const row = db
      .prepare('SELECT * FROM pod_handoff_items WHERE id = ? AND business_id = ?')
      .get(params.itemId, actor.businessId) as
      | {
          id: string;
          pod_id: string;
          kind: PodHandoffItem['kind'];
          title_fa: string;
          stage: LifecycleStage;
          action_state?: string;
          created_by_user_id: string;
          assigned_to_user_id: string | null;
          amount_rial: number | null;
          trace_json: string;
          low_confidence_fields_json: string;
          created_at_jalali: string;
        }
      | undefined;

    if (!row) {
      throw new HttpServiceError(404, 'مورد ارجاع یافت نشد.');
    }

    const podRow = db
      .prepare('SELECT member_user_ids_json FROM work_pods WHERE id = ? AND business_id = ?')
      .get(row.pod_id, actor.businessId) as { member_user_ids_json: string } | undefined;
    const members: string[] = podRow ? JSON.parse(podRow.member_user_ids_json) : [];
    const isAuthorizedMember =
      actorRoleId === 'admin' ||
      actorRoleId === 'accountant' ||
      row.created_by_user_id === actor.userId ||
      row.assigned_to_user_id === actor.userId ||
      members.includes(actor.userId);
    if (!isAuthorizedMember) {
      throw new HttpServiceError(403, 'شما مجاز به تغییر وضعیت این ارجاع نیستید.');
    }

    const allowedNext = HANDOFF_STAGE_TRANSITIONS[row.stage] ?? [];
    if (params.nextStage !== row.stage && !allowedNext.includes(params.nextStage)) {
      throw new HttpServiceError(
        409,
        `تغییر وضعیت ارجاع از «${row.stage}» به «${params.nextStage}» مجاز نیست.`
      );
    }

    if ((params.nextStage === 'approved' || params.nextStage === 'posted') && actorPolicy) {
      const evalCheck = evaluateActionPolicy({
        policy: actorPolicy,
        amountRial: row.amount_rial ?? 0,
        warehouseId: null,
        isWithinShift: isWithinShiftWindow(actorPolicy.shift),
        action: 'approve_posting',
      });
      if (!evalCheck.allowed) {
        throw new HttpServiceError(403, evalCheck.reasonFa || 'خارج از سقف تأیید مجاز.');
      }
    }

    const nextCanonicalState = deriveDefaultHandoffStateFromStage(params.nextStage);
    const derivedStage = deriveStageFromHandoffState(nextCanonicalState);
    const nowIso = new Date().toISOString();
    const updatedJalali = jalaliDateLabel(todayIsoDate());
    db.prepare(
      'UPDATE pod_handoff_items SET stage = ?, action_state = ?, updated_at_jalali = ?, updated_at = ? WHERE id = ? AND business_id = ?'
    ).run(derivedStage, nextCanonicalState, updatedJalali, nowIso, row.id, actor.businessId);
    db.prepare('UPDATE work_pods SET updated_at = ? WHERE id = ? AND business_id = ?').run(
      nowIso,
      row.pod_id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'تغییر وضعیت ارجاع غرفه',
      targetType: 'pod_handoff',
      targetId: row.id,
      summary: `تغییر وضعیت «${row.title_fa}» از «${statusLabelFa(row.stage)}» به «${statusLabelFa(derivedStage)}»`,
      beforeJson: JSON.stringify({ stage: row.stage, actionState: row.action_state }),
      afterJson: JSON.stringify({ stage: derivedStage, actionState: nextCanonicalState }),
    });

    return {
      item: {
        id: row.id,
        podId: row.pod_id,
        kind: row.kind,
        titleFa: row.title_fa,
        stage: derivedStage,
        createdByUserId: row.created_by_user_id,
        assignedToUserId: row.assigned_to_user_id ?? undefined,
        amountRial: row.amount_rial ?? undefined,
        trace: JSON.parse(row.trace_json) as DocumentSourceTrace,
        lowConfidenceFields: JSON.parse(row.low_confidence_fields_json) as string[],
        createdAtJalali: row.created_at_jalali,
        updatedAtJalali: updatedJalali,
      },
    };
  });
}

export function addPodPinnedNoteTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { podId: string; noteFa: string }
): { pinnedNotes: string[] } {
  return runInTransaction(db, () => {
    const clean = String(params.noteFa || '').trim();
    if (clean.length < 2) {
      throw new HttpServiceError(400, 'متن یادداشت سنجاق‌شده الزامی است.');
    }
    const row = db
      .prepare('SELECT id, name_fa, member_user_ids_json, pinned_notes_json FROM work_pods WHERE id = ? AND business_id = ?')
      .get(params.podId, actor.businessId) as
      | { id: string; name_fa: string; member_user_ids_json: string; pinned_notes_json: string }
      | undefined;
    if (!row) {
      throw new HttpServiceError(404, 'غرفه کاری یافت نشد.');
    }
    // The notes are shown to the pod's members and the owner; nobody else adds to them or gets them back.
    const auth = resolveActorAuth(db, actor);
    const members = JSON.parse(row.member_user_ids_json) as string[];
    if (!auth.active || (!auth.isOwnerOrAdmin && !members.includes(actor.userId))) {
      throw new HttpServiceError(403, 'شما عضو این غرفه همکاری نیستید.');
    }

    const notes = JSON.parse(row.pinned_notes_json) as string[];
    const nextNotes = [clean.slice(0, 200), ...notes].slice(0, 12);
    const nowIso = new Date().toISOString();

    db.prepare('UPDATE work_pods SET pinned_notes_json = ?, updated_at = ? WHERE id = ? AND business_id = ?').run(
      JSON.stringify(nextNotes),
      nowIso,
      row.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'سنجاق یادداشت در غرفه',
      targetType: 'work_pod',
      targetId: row.id,
      summary: `یادداشت جدید در «${row.name_fa}» ثبت شد`,
    });

    return { pinnedNotes: nextNotes };
  });
}

const REVIEW_ITEM_OUT_OF_SCOPE_FA = 'این سند در محدوده کاری شما نیست.';

export function verifyOcrReviewFieldsTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { reviewId: string; fieldKeys: string[] }
): { reviewItem: OcrReviewItem } {
  return runInTransaction(db, () => {
    const row = db
      .prepare('SELECT data_json, status, verified_fields_json FROM review_queue WHERE id = ? AND business_id = ?')
      .get(params.reviewId, actor.businessId) as
      | { data_json: string; status: OcrReviewItem['status']; verified_fields_json?: string | null }
      | undefined;
    if (!row) {
      throw new HttpServiceError(404, 'آیتم صف بررسی یافت نشد.');
    }

    const item = JSON.parse(row.data_json) as OcrReviewItem;
    if (!canSeeReviewItem(resolveActorAuth(db, actor), item)) {
      throw new HttpServiceError(403, REVIEW_ITEM_OUT_OF_SCOPE_FA);
    }
    const existingKeys = new Set<string>(item.verifiedFields ?? []);
    if (row.verified_fields_json) {
      try {
        const parsed = JSON.parse(row.verified_fields_json);
        if (Array.isArray(parsed)) parsed.forEach((k) => existingKeys.add(String(k)));
      } catch {
        // ignore
      }
    }
    for (const k of params.fieldKeys) {
      if (String(k).trim()) existingKeys.add(String(k).trim());
    }

    const nextKeys = [...existingKeys];
    item.verifiedFields = nextKeys;
    item.status = row.status;

    db.prepare('UPDATE review_queue SET verified_fields_json = ?, data_json = ? WHERE id = ? AND business_id = ?').run(
      JSON.stringify(nextKeys),
      JSON.stringify(item),
      item.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'تأیید دستی فیلد OCR',
      targetType: 'review_queue',
      targetId: item.id,
      summary: `تأیید دستی فیلدهای ${nextKeys.join('، ')} برای «${item.title}»`,
    });

    return { reviewItem: item };
  });
}

export function handoffOcrReviewToPodTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { reviewId: string; podId: string; targetWarehouseUserId?: string }
): { item: PodHandoffItem } {
  return runInTransaction(db, () => {
    const actorPolicy = loadUserPolicyRow(db, actor.businessId, actor.userId);
    if (actorPolicy) {
      const check = evaluateActionPolicy({
        policy: actorPolicy,
        warehouseId: null,
        isWithinShift: isWithinShiftWindow(actorPolicy.shift),
        action: 'handoff_to_pod',
      });
      if (!check.allowed) {
        throw new HttpServiceError(403, check.reasonFa || 'مجوز ارجاع به غرفه همکاری وجود ندارد.');
      }
    }

    const revRow = db
      .prepare('SELECT data_json, status, verified_fields_json FROM review_queue WHERE id = ? AND business_id = ?')
      .get(params.reviewId, actor.businessId) as
      | { data_json: string; status: OcrReviewItem['status']; verified_fields_json?: string | null }
      | undefined;
    if (!revRow) {
      throw new HttpServiceError(404, 'آیتم صف بررسی یافت نشد.');
    }

    const podRow = db
      .prepare('SELECT * FROM work_pods WHERE id = ? AND business_id = ?')
      .get(params.podId, actor.businessId) as
      | {
          id: string;
          name_fa: string;
          member_user_ids_json: string;
          allowed_kinds_json: string;
          auto_draft_for_target_role: number;
          pinned_notes_json: string;
        }
      | undefined;
    if (!podRow) {
      throw new HttpServiceError(404, 'غرفه کاری یافت نشد.');
    }

    const memberUserIds = JSON.parse(podRow.member_user_ids_json) as string[];
    const auth = resolveActorAuth(db, actor);
    if (!canSeeReviewItem(auth, JSON.parse(revRow.data_json) as OcrReviewItem)) {
      throw new HttpServiceError(403, REVIEW_ITEM_OUT_OF_SCOPE_FA);
    }
    // The same people who may hand anything else into this pod.
    if (!auth.isOwnerOrAdmin && !auth.activeRoles.includes('accountant') && !memberUserIds.includes(actor.userId)) {
      throw new HttpServiceError(403, 'شما عضو این غرفه همکاری نیستید.');
    }
    let targetUserId = String(params.targetWarehouseUserId || '').trim();
    if (!targetUserId) {
      const fallbackMember = memberUserIds.find((uid) => uid !== actor.userId) ?? memberUserIds[0] ?? actor.userId;
      targetUserId = fallbackMember;
    }

    const targetUser = db
      .prepare('SELECT id FROM users WHERE id = ? AND business_id = ?')
      .get(targetUserId, actor.businessId) as { id: string } | undefined;
    if (!targetUser) {
      throw new HttpServiceError(400, 'همکار مقصد در این کسب‌وکار یافت نشد.');
    }

    const reviewItem = JSON.parse(revRow.data_json) as OcrReviewItem;
    const verifiedKeys = new Set<string>(reviewItem.verifiedFields ?? []);
    if (revRow.verified_fields_json) {
      try {
        const parsed = JSON.parse(revRow.verified_fields_json);
        if (Array.isArray(parsed)) parsed.forEach((k) => verifiedKeys.add(String(k)));
      } catch {
        // ignore
      }
    }

    const pod: WorkPod = {
      id: podRow.id,
      nameFa: podRow.name_fa,
      memberUserIds,
      allowedKinds: JSON.parse(podRow.allowed_kinds_json) as PodHandoffItem['kind'][],
      autoDraftForTargetRole: podRow.auto_draft_for_target_role === 1,
      pinnedNotes: JSON.parse(podRow.pinned_notes_json) as string[],
      items: [],
    };

    const draft = buildOcrDocumentDraft(reviewItem, [...verifiedKeys]);
    const nowJalali = jalaliDateLabel(todayIsoDate());
    const built = buildPodHandoffFromOcr({
      pod,
      draft,
      buyerUserId: actor.userId,
      targetWarehouseUserId: targetUser.id,
      nowJalali,
    });

    if (!built.ok || !built.item) {
      throw new HttpServiceError(400, built.errorFa || 'برخی فیلدهای OCR نیاز به بررسی دستی دارند.');
    }

    const nowIso = new Date().toISOString();
    const itemId = `hoff_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const canonicalState = deriveDefaultHandoffStateFromStage(built.item.stage);
    const derivedStage = deriveStageFromHandoffState(canonicalState);
    const item: PodHandoffItem = { ...built.item, id: itemId, stage: derivedStage };

    db.prepare(
      `INSERT INTO pod_handoff_items (
        id, pod_id, business_id, kind, title_fa, stage, action_state, created_by_user_id, assigned_to_user_id,
        amount_rial, trace_json, low_confidence_fields_json, created_at_jalali, updated_at_jalali, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      item.id,
      item.podId,
      actor.businessId,
      item.kind,
      item.titleFa.slice(0, 140),
      item.stage,
      canonicalState,
      item.createdByUserId,
      item.assignedToUserId ?? null,
      item.amountRial ?? null,
      JSON.stringify(item.trace),
      JSON.stringify(item.lowConfidenceFields),
      item.createdAtJalali,
      item.updatedAtJalali,
      nowIso,
      nowIso
    );

    db.prepare('UPDATE work_pods SET updated_at = ? WHERE id = ? AND business_id = ?').run(
      nowIso,
      pod.id,
      actor.businessId
    );

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ارجاع فاکتور OCR به غرفه همکاری',
      targetType: 'pod_handoff',
      targetId: item.id,
      summary: `ارجاع «${item.titleFa}» به «${pod.nameFa}»`,
    });

    return { item };
  });
}

const PAYROLL_SETTLED = new Set<PayrollRun['status']>(['approved', 'batch_paid', 'posted']);
/** For each step: the stages another list of the month must not have reached with the same person. */
const PAYROLL_TAKEN_BY: Partial<Record<PayrollRun['status'], ReadonlySet<PayrollRun['status']>>> = {
  approved: PAYROLL_SETTLED,
  batch_paid: new Set<PayrollRun['status']>(['batch_paid', 'posted']),
  posted: new Set<PayrollRun['status']>(['posted']),
};
/** A list that is not approved yet and whose month cannot be read can go no further, so it holds nothing back either. */
const isUnreadableDraft = (r: { period_jalali: string; status: PayrollRun['status'] }) =>
  !PAYROLL_SETTLED.has(r.status) && !parsePayrollPeriod(r.period_jalali);

interface PayrollRunRow {
  id: string;
  period_jalali: string;
  status: PayrollRun['status'];
  lines: PayrollLine[];
}

function loadPayrollRuns(db: DatabaseSync, businessId: string): PayrollRunRow[] {
  return (
    db.prepare('SELECT id, period_jalali, status, lines_json FROM payroll_runs WHERE business_id = ?').all(businessId) as Array<
      Omit<PayrollRunRow, 'lines'> & { lines_json: string }
    >
  ).map(({ lines_json, ...r }) => ({ ...r, lines: JSON.parse(lines_json) as PayrollLine[] }));
}

/** People who are already in another list of this period that reached one of these stages: approved, paid or posted unless told otherwise. */
function paidInPeriod(
  runs: PayrollRunRow[],
  periodKey: string,
  exceptRunId?: string,
  stages: ReadonlySet<PayrollRun['status']> = PAYROLL_SETTLED
): Set<string> {
  return new Set(
    runs
      .filter((r) => r.id !== exceptRunId && stages.has(r.status) && payrollPeriodKey(r.period_jalali) === periodKey)
      .flatMap((r) => r.lines.map((l) => l.employeeId))
  );
}

/**
 * The advance on a staff file becomes an asset in the ledger once, the first time payroll is posted for
 * that person. Files hold advances given before or outside this app, so the other side is the opening balance.
 */
function openStaffAdvanceTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  employee: { id: string; name: string; advancesRial: number },
  nowIso: string
): void {
  const id = `jrn_adv_open_${employee.id}`;
  if (employee.advancesRial <= 0 || db.prepare('SELECT 1 FROM journal_entries WHERE id = ?').get(id)) return;
  const lines: JournalEntry['lines'] = [
    { accountCode: '1150', accountName: ACCOUNT_NAMES['1150'], debitRial: employee.advancesRial, creditRial: 0 },
    { accountCode: '3100', accountName: ACCOUNT_NAMES['3100'], debitRial: 0, creditRial: employee.advancesRial },
  ];
  assertJournalBalanced(lines);
  db.prepare(
    `INSERT INTO journal_entries (
      id, business_id, date_iso, reference_type, reference_id, description,
      lines_json, created_by, created_at, is_reversal, reverses_entry_id
    ) VALUES (?, ?, ?, 'opening', ?, ?, ?, ?, ?, 0, NULL)`
  ).run(
    id, actor.businessId, todayIsoDate(), employee.id, `مانده افتتاحیه مساعده ${employee.name}`,
    JSON.stringify(lines), actor.userId, nowIso
  );
}

export function createPayrollRunTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: {
    periodJalali: string;
    adjustmentsByEmployee?: ComputePayrollRunInput['adjustmentsByEmployee'];
  }
): { payrollRun: PayrollRun } {
  return runInTransaction(db, () => {
    assertActorPermission(db, actor, 'hr.payroll.prepare', {}, 'دسترسی به ایجاد لیست حقوق و دستمزد مجاز نیست.');

    if (!parsePayrollPeriod(params.periodJalali)) {
      throw new HttpServiceError(400, 'دورهٔ لیست حقوق باید یک سال و یک ماه شمسی باشد، مثلاً ۱۴۰۵/۱۰.');
    }
    const periodJalali = payrollPeriodKey(params.periodJalali);
    const periodLabel = payrollPeriodLabel(periodJalali);

    const employees = (
      db
        .prepare('SELECT * FROM employees WHERE business_id = ? ORDER BY created_at DESC')
        .all(actor.businessId) as Array<{
        id: string;
        business_id: string;
        full_name: string;
        role_title: string;
        phone: string;
        base_salary_rial: number;
        advances_rial: number;
        hire_date_iso: string;
        status: 'active' | 'inactive';
        created_at: string;
      }>
    ).map(
      (r): EmployeeRecord => ({
        id: r.id,
        businessId: r.business_id,
        fullName: r.full_name,
        roleTitle: r.role_title,
        phone: r.phone,
        baseSalaryRial: r.base_salary_rial,
        advancesRial: r.advances_rial,
        hireDateIso: r.hire_date_iso,
        status: r.status,
        createdAt: r.created_at,
      })
    );

    if (employees.filter((e) => e.status === 'active').length === 0) {
      throw new HttpServiceError(400, 'هیچ پرسنل فعالی برای محاسبه حقوق ثبت نشده است.');
    }

    const runs = loadPayrollRuns(db, actor.businessId);
    const samePeriod = runs.filter((r) => payrollPeriodKey(r.period_jalali) === periodJalali);
    if (samePeriod.some((r) => r.status === 'accountant_review')) {
      throw new HttpServiceError(409, `لیست حقوق ${periodLabel} در انتظار بررسی حسابدار است؛ اول همان را تعیین تکلیف کنید.`);
    }
    // A file without a salary is a person whose pay is not known yet, not someone who is paid nothing.
    const salaried = employees.filter((e) => e.status === 'active' && e.baseSalaryRial > 0);
    if (salaried.length === 0) {
      throw new HttpServiceError(400, 'برای هیچ همکار فعالی حقوق پایه ثبت نشده است؛ اول حقوق پایه را در پرونده‌اش وارد کنید.');
    }
    const paid = paidInPeriod(runs, periodJalali);
    const unpaid = salaried.filter((e) => !paid.has(e.id));
    if (unpaid.length === 0) {
      throw new HttpServiceError(409, `حقوق همه پرسنل فعال برای ${periodLabel} قبلاً تأیید یا ثبت شده است.`);
    }
    // A draft is only a calculation: the new one takes its place.
    const replaced = samePeriod.filter((r) => r.status === 'draft');
    for (const r of replaced) db.prepare('DELETE FROM payroll_runs WHERE id = ? AND business_id = ?').run(r.id, actor.businessId);

    // An advance that another open list already holds back is not there to be held back again.
    const promised = new Map<string, number>();
    for (const r of runs) {
      if (r.status === 'posted' || r.status === 'reversed' || replaced.includes(r) || isUnreadableDraft(r)) continue;
      for (const l of r.lines) promised.set(l.employeeId, (promised.get(l.employeeId) ?? 0) + payrollHeldBack(l).advanceRial);
    }
    const payable = unpaid.map((e) => ({ ...e, advancesRial: Math.max(0, e.advancesRial - (promised.get(e.id) ?? 0)) }));
    for (const e of payable) {
      if (Number(params.adjustmentsByEmployee?.[e.id]?.advanceDeductionRial ?? 0) > e.advancesRial) {
        throw new HttpServiceError(400, `کسر مساعده «${e.fullName}» از مانده مساعده او (${formatToman(e.advancesRial)}) بیشتر است.`);
      }
    }

    const id = `pr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const run = computePayrollRun({
      id,
      periodJalali,
      employees: payable,
      adjustmentsByEmployee: params.adjustmentsByEmployee,
    });
    const nowIso = new Date().toISOString();

    db.prepare(
      `INSERT INTO payroll_runs (
        id, business_id, period_jalali, status, policy_disclaimer_fa, lines_json, journal_entry_id, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
    ).run(
      run.id,
      actor.businessId,
      run.periodJalali,
      run.status,
      run.policyDisclaimerFa,
      JSON.stringify(run.lines),
      actor.userId,
      nowIso,
      nowIso
    );

    const totalNet = run.lines.reduce((s, l) => s + l.netPayableRial, 0);
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'ایجاد پیش‌نویس حقوق و دستمزد',
      targetType: 'payroll_run',
      targetId: run.id,
      summary: `لیست حقوق ${periodLabel} برای ${run.lines.length} نفر به جمع خالص ${formatToman(totalNet)}${replaced.length > 0 ? '؛ جایگزین پیش‌نویس قبلی همین دوره' : ''}`,
      ...(replaced.length > 0 ? { beforeJson: JSON.stringify(replaced) } : {}),
    });

    return { payrollRun: run };
  });
}

/**
 * What a posted list took off the advance of each person. Lists posted before this was kept on the line answer
 * only when it cannot have been anything else; null means it is not known.
 */
function recoveredAdvances(
  db: DatabaseSync,
  lines: PayrollLine[],
  entry: { lines: JournalEntry['lines']; createdAt: string }
): Map<string, number> | null {
  if (lines.every((l) => l.advanceRecoveredRial !== undefined)) return new Map(lines.map((l) => [l.employeeId, l.advanceRecoveredRial!]));
  const held = lines.map((l) => ({ employeeId: l.employeeId, ...payrollHeldBack(l) }));
  const credited = entry.lines.filter((l) => l.accountCode === '1150').reduce((sum, l) => sum + l.creditRial, 0);
  if (held.reduce((sum, h) => sum + h.advanceRial + h.loanRial, 0) !== credited) return null;
  // Before advances were on the books, a list could hold back more than was owed without leaving a trace of it.
  const opened = db.prepare('SELECT 1 FROM journal_entries WHERE id = ? AND created_at <= ?');
  if (held.some((h) => h.advanceRial > 0 && !opened.get(`jrn_adv_open_${h.employeeId}`, entry.createdAt))) return null;
  return new Map(held.map((h) => [h.employeeId, h.advanceRial]));
}

/**
 * Takes back a list that was approved, paid or posted. What it posted gets a mirror entry dated today and the
 * advances it recovered are owed again; the list stays, with the reason, and its month is free for a corrected one.
 */
export function reversePayrollRunTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { runId: string; expectedStatus: unknown; reason: unknown }
): { runId: string; status: 'reversed'; reversalEntryId?: string } {
  const denied = 'برگرداندن لیست حقوق فقط برای مدیر یا حسابدارِ دارای دسترسی حقوق مجاز است.';
  assertActorPermission(db, actor, 'finance.payroll.approve', {}, denied);
  const reason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 200) : '';
  if (reason.length < 3) throw new HttpServiceError(400, 'دلیل برگرداندن لیست حقوق را بنویسید.');
  if (typeof params.expectedStatus !== 'string' || !params.expectedStatus) throw new HttpServiceError(400, 'مرحلهٔ این لیست حقوق مشخص نیست.');

  return runInTransaction(db, () => {
    const row = db.prepare('SELECT id, period_jalali, status, lines_json, journal_entry_id FROM payroll_runs WHERE id = ? AND business_id = ?').get(params.runId, actor.businessId) as
      | { id: string; period_jalali: string; status: PayrollRun['status']; lines_json: string; journal_entry_id: string | null }
      | undefined;
    if (!row) throw new HttpServiceError(404, 'لیست حقوق یافت نشد.');
    if (row.status === 'reversed') throw new HttpServiceError(409, 'این لیست حقوق پیش‌تر برگردانده شده است.');
    if (row.status !== params.expectedStatus) {
      throw new HttpServiceError(409, `این لیست حقوق اکنون «${PAYROLL_STATUS_FA[row.status]}» است؛ چیزی عوض نشد. صفحه را تازه کنید.`);
    }
    if (!PAYROLL_SETTLED.has(row.status)) {
      throw new HttpServiceError(409, 'این لیست هنوز تأیید نشده است و برگرداندن نمی‌خواهد؛ به پیش‌نویس برگردانید یا لیست تازه بسازید.');
    }

    const lines = JSON.parse(row.lines_json) as PayrollLine[];
    const periodLabel = payrollPeriodLabel(row.period_jalali);
    const nowIso = new Date().toISOString();
    let reversalEntryId: string | undefined;
    if (row.status === 'posted') {
      assertActorPermission(db, actor, 'finance.payroll.post', {}, denied);
      const entry = db
        .prepare(
          `SELECT * FROM journal_entries j WHERE j.id = ? AND j.business_id = ?
             AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.business_id = j.business_id AND r.reverses_entry_id = j.id)`
        )
        .get(row.journal_entry_id, actor.businessId) as
        | { id: string; date_iso: string; description: string; lines_json: string; created_by: string; created_at: string }
        | undefined;
      if (!entry) throw new HttpServiceError(409, 'سند این لیست حقوق در دفتر پیدا نشد و خودکار برگردانده نمی‌شود.');
      const original: JournalEntry = {
        id: entry.id, businessId: actor.businessId, dateIso: entry.date_iso, referenceType: 'expense', referenceId: row.id,
        description: entry.description, lines: JSON.parse(entry.lines_json), createdBy: entry.created_by, createdAt: entry.created_at,
      };
      // Like an expense: a closed period is closed for taking back too.
      assertPostingDateOpen(db, actor.businessId, original.dateIso);
      assertPostingDateOpen(db, actor.businessId, todayIsoDate());

      const recovered = recoveredAdvances(db, lines, original);
      if (!recovered) {
        throw new HttpServiceError(409, 'این لیست با نسخهٔ قدیمی برنامه ثبت شده و معلوم نیست از مساعدهٔ هر نفر دقیقاً چقدر کم شده است؛ خودکار برگردانده نمی‌شود.');
      }
      const giveBack = db.prepare('UPDATE employees SET advances_rial = advances_rial + ? WHERE id = ? AND business_id = ?');
      for (const l of lines) {
        const rial = recovered.get(l.employeeId) ?? 0;
        if (rial > 0 && Number(giveBack.run(rial, l.employeeId, actor.businessId).changes) !== 1) {
          throw new HttpServiceError(409, `پروندهٔ «${l.employeeName}» پیدا نشد و مساعدهٔ او برنگشت؛ چیزی عوض نشد.`);
        }
      }
      const reversal = createReversalJournal(original, reason, actor.userId, todayIsoDate(), nowIso);
      insertJournalEntryRow(db, reversal);
      reversalEntryId = reversal.id;
    }

    db.prepare("UPDATE payroll_runs SET status = 'reversed', reversal_reason = ?, updated_at = ? WHERE id = ? AND business_id = ?").run(
      reason, nowIso, row.id, actor.businessId
    );
    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'برگرداندن لیست حقوق',
      targetType: 'payroll_run',
      targetId: row.id,
      summary: `لیست حقوق ${periodLabel} از «${PAYROLL_STATUS_FA[row.status]}» برگردانده شد (${reason})`,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: 'reversed', reason, reversalEntryId: reversalEntryId ?? null }),
    });
    return { runId: row.id, status: 'reversed', reversalEntryId };
  });
}

/** Moves a list one step. A press that comes late or twice is refused with the stage the list is in now. */
export function transitionPayrollRunTx(
  db: DatabaseSync,
  actor: LifecycleActor,
  params: { runId: string; nextStatus: PayrollRun['status']; /** The stage the person saw when they pressed. */ expectedStatus?: string }
): { payrollRun: PayrollRun; journalEntry?: JournalEntry } {
  return runInTransaction(db, () => {
    const row = db
      .prepare('SELECT * FROM payroll_runs WHERE id = ? AND business_id = ?')
      .get(params.runId, actor.businessId) as
      | {
          id: string;
          business_id: string;
          period_jalali: string;
          status: PayrollRun['status'];
          policy_disclaimer_fa: string;
          lines_json: string;
          journal_entry_id: string | null;
          created_by?: string | null;
        }
      | undefined;

    if (!row) {
      throw new HttpServiceError(404, 'لیست حقوق یافت نشد.');
    }

    const nextLabel = PAYROLL_STATUS_FA[params.nextStatus];
    if (!nextLabel) throw new HttpServiceError(400, 'مرحلهٔ خواسته‌شده برای لیست حقوق شناخته نشد.');
    const isStale = params.expectedStatus !== undefined && params.expectedStatus !== row.status;
    if (isStale || !(PAYROLL_TRANSITIONS[row.status] ?? []).includes(params.nextStatus)) {
      throw new HttpServiceError(
        409,
        `این لیست حقوق اکنون «${PAYROLL_STATUS_FA[row.status]}» است و به «${nextLabel}» نرفت؛ چیزی عوض نشد. صفحه را تازه کنید.`
      );
    }

    const preparing = params.nextStatus === 'draft' || params.nextStatus === 'accountant_review';
    const auth = assertActorPermission(
      db,
      actor,
      preparing
        ? ['hr.payroll.prepare', 'finance.payroll.approve']
        : params.nextStatus === 'posted'
          ? 'finance.payroll.post'
          : 'finance.payroll.approve',
      {},
      preparing
        ? 'دسترسی به عملیات حقوق و دستمزد مجاز نیست.'
        : 'تأیید، پرداخت و ثبت حسابداری حقوق فقط برای مدیر یا حسابدارِ دارای دسترسی حقوق مجاز است.'
    );

    // Maker-checker control via canonical Segregation of Duties engine
    const sodException =
      params.nextStatus === 'approved'
        ? enforceSegregationOfDuties(db, actor, auth, {
            action: 'payroll.approve',
            creatorUserId: row.created_by,
          })
        : null;

    const lines = JSON.parse(row.lines_json) as PayrollLine[];
    const periodLabel = payrollPeriodLabel(row.period_jalali);
    if (params.nextStatus !== 'draft' && isUnreadableDraft(row)) {
      throw new HttpServiceError(409, `ماهِ لیست حقوق «${row.period_jalali}» معلوم نیست؛ با انتخاب سال و ماه لیست تازه بسازید.`);
    }
    const takenBy = PAYROLL_TAKEN_BY[params.nextStatus];
    if (takenBy) {
      const paid = paidInPeriod(loadPayrollRuns(db, actor.businessId), payrollPeriodKey(row.period_jalali), row.id, takenBy);
      const twice = lines.filter((l) => paid.has(l.employeeId)).map((l) => `«${l.employeeName}»`);
      if (twice.length > 0) {
        throw new HttpServiceError(
          409,
          params.nextStatus === 'approved'
            ? `حقوق ${twice.join('، ')} برای ${periodLabel} قبلاً در لیست دیگری تأیید شده است؛ این لیست را به پیش‌نویس برگردانید و دوباره بسازید.`
            : `حقوق ${twice.join('، ')} برای ${periodLabel} قبلاً در لیست دیگری پرداخت یا ثبت شده است؛ این لیست دوباره ثبت نمی‌شود.`
        );
      }
    }
    const nowIso = new Date().toISOString();
    let journalEntryId = row.journal_entry_id ?? undefined;
    let createdJournal: JournalEntry | undefined;

    if (params.nextStatus === 'posted') {
      assertPostingDateOpen(db, actor.businessId, todayIsoDate());
      const totalGross = lines.reduce(
        (s, l) => s + l.baseSalaryRial + l.overtimePayRial + l.commissionRial,
        0
      );
      let totalTaxAndInsurance = 0;
      let totalAdvanceAndLoan = 0;
      const selectEmployee = db.prepare('SELECT advances_rial FROM employees WHERE id = ? AND business_id = ?');
      for (const l of lines) {
        if (l.netPayableRial > l.baseSalaryRial + l.overtimePayRial + l.commissionRial) {
          throw new HttpServiceError(400, `خالص پرداختی «${l.employeeName}» از حقوق ناخالص او بیشتر است؛ لیست را دوباره بسازید.`);
        }
        const heldBack = payrollHeldBack(l);
        const owedRial = (selectEmployee.get(l.employeeId, actor.businessId) as { advances_rial: number } | undefined)?.advances_rial ?? 0;
        // Lists made by an older version can hold back more than is owed; the rest is owed back to the person (2100 below).
        const recoveredRial = Math.min(heldBack.advanceRial, owedRial);
        openStaffAdvanceTx(db, actor, { id: l.employeeId, name: l.employeeName, advancesRial: owedRial }, nowIso);
        db.prepare('UPDATE employees SET advances_rial = advances_rial - ? WHERE id = ? AND business_id = ?').run(
          recoveredRial, l.employeeId, actor.businessId
        );
        l.advanceRecoveredRial = recoveredRial;
        totalTaxAndInsurance += heldBack.taxAndInsuranceRial;
        totalAdvanceAndLoan += recoveredRial + heldBack.loanRial;
      }
      const totalNet = lines.reduce((s, l) => s + l.netPayableRial, 0);

      // Nothing may be left to pay out: an advance can take the whole month.
      if (totalGross <= 0) {
        throw new HttpServiceError(400, 'جمع حقوق ناخالص باید بزرگ‌تر از صفر باشد.');
      }

      // Build balanced double-entry payroll lines (Gross Expense vs Liabilities + Deductions + Net Bank)
      const effectiveCredits = totalNet + totalTaxAndInsurance + totalAdvanceAndLoan;
      const journalLines: JournalEntry['lines'] = [
        {
          accountCode: '6100',
          accountName: `${ACCOUNT_NAMES['6100']} (حقوق ناخالص)`,
          debitRial: totalGross,
          creditRial: 0,
        },
      ];
      if (totalNet > 0) {
        journalLines.push({
          accountCode: '1020',
          accountName: `${ACCOUNT_NAMES['1020']} (خالص پرداختی حقوق)`,
          debitRial: 0,
          creditRial: totalNet,
        });
      }
      if (totalTaxAndInsurance > 0) {
        journalLines.push({
          accountCode: '2100',
          accountName: `${ACCOUNT_NAMES['2100']} (بدهی مالیات و بیمه سهم کارمند)`,
          debitRial: 0,
          creditRial: totalTaxAndInsurance,
        });
      }
      if (totalAdvanceAndLoan > 0) {
        journalLines.push({
          accountCode: '1150',
          accountName: `${ACCOUNT_NAMES['1150']} (کسر مساعده و وام پرسنل)`,
          debitRial: 0,
          creditRial: totalAdvanceAndLoan,
        });
      }
      // If rounding/clamping left a residual gap between gross and credit total, record it as payroll payable
      const residualCredit = totalGross - effectiveCredits;
      if (residualCredit > 0) {
        journalLines.push({
          accountCode: '2100',
          accountName: `${ACCOUNT_NAMES['2100']} (سایر تعهدات حقوق)`,
          debitRial: 0,
          creditRial: residualCredit,
        });
      }

      const jId = `jrn_pr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;
      const journal: JournalEntry = {
        id: jId,
        businessId: actor.businessId,
        dateIso: todayIsoDate(),
        referenceType: 'expense',
        referenceId: row.id,
        description: `ثبت سند کامل حقوق و دستمزد ${periodLabel} (ناخالص ${formatToman(totalGross)} / خالص ${formatToman(totalNet)} / کسورات و تعهدات ${formatToman(totalTaxAndInsurance + totalAdvanceAndLoan)})`,
        lines: journalLines,
        createdBy: actor.userId,
        createdAt: nowIso,
      };
      assertJournalBalanced(journal.lines);

      db.prepare(
        `INSERT INTO journal_entries (
          id, business_id, date_iso, reference_type, reference_id, description,
          lines_json, created_by, created_at, is_reversal, reverses_entry_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)`
      ).run(
        journal.id,
        journal.businessId,
        journal.dateIso,
        journal.referenceType,
        journal.referenceId,
        journal.description,
        JSON.stringify(journal.lines),
        journal.createdBy,
        journal.createdAt
      );
      journalEntryId = journal.id;
      createdJournal = journal;
    }

    const moved = db.prepare(
      'UPDATE payroll_runs SET status = ?, journal_entry_id = ?, lines_json = ?, updated_at = ? WHERE id = ? AND business_id = ? AND status = ?'
    ).run(params.nextStatus, journalEntryId ?? null, JSON.stringify(lines), nowIso, row.id, actor.businessId, row.status);
    if (Number(moved.changes) !== 1) throw new HttpServiceError(409, 'وضعیت این لیست حقوق هم‌زمان عوض شد؛ صفحه را تازه کنید.');

    insertAuditLogRow(db, {
      businessId: actor.businessId,
      userId: actor.userId,
      userName: actor.name,
      userRole: actor.role,
      action: 'به‌روزرسانی وضعیت حقوق و دستمزد',
      targetType: 'payroll_run',
      targetId: row.id,
      summary: `وضعیت لیست حقوق ${periodLabel} به «${nextLabel}» تغییر یافت`,
      beforeJson: JSON.stringify({ status: row.status }),
      afterJson: JSON.stringify({ status: params.nextStatus, journalEntryId, ...sodAudit(sodException) }),
    });

    return {
      payrollRun: {
        id: row.id,
        periodJalali: row.period_jalali,
        status: params.nextStatus,
        policyDisclaimerFa: row.policy_disclaimer_fa,
        lines,
        journalEntryId,
      },
      journalEntry: createdJournal,
    };
  });
}
