import { JALALI_MONTH_NAMES, jalaliDateLabel, todayIsoDate } from './jalali.ts';
import { applyBasisPoints, assertNonNegativeRial } from './money.ts';
import { formatNumberFa, normalizePersianText, parsePersianSpokenAmountToman, toAsciiDigits, toPersianDigits, WORD_NUMBERS } from './persian.ts';
import type {
  OcrDocumentDraft,
  OcrFieldExtraction,
  PayrollLine,
  PayrollRun,
  PodHandoffItem,
  RoleId,
  RoleWorkspaceConfig,
  ShiftWindow,
  SourceTrace as DocumentSourceTrace,
  UserPolicy,
  WorkPod,
} from './osContracts.ts';
import type { EmployeeRecord, OcrReviewItem, UserRole } from './types.ts';

export * from './osContracts.ts';

export const DEFAULT_POLICY_DISCLAIMER_FA =
  'برآورد مالیات و بیمه سهم کارمند بر اساس نرخ جاری محاسبه شده و پیش از پرداخت نهایی نیازمند تأیید حسابدار یا منبع رسمی است.';

export function userRoleToRoleId(role: UserRole): RoleId {
  switch (role) {
    case 'owner':
      return 'admin';
    case 'accountant':
      return 'accountant';
    case 'buyer':
      return 'buyer';
    case 'warehouse':
      return 'warehouse';
    case 'salesperson':
      return 'sales';
    case 'hr':
      return 'hr';
    case 'restricted':
    default:
      // Fail closed: unrecognized roles MUST NEVER escalate to admin!
      return 'restricted';
  }
}

/**
 * The role a screen is drawn for, from wherever it came (a saved policy, a newer server, a picker).
 * A role the app has no desk for is the most limited one: it must never open the app wider, and it
 * must never leave the screens with nothing to draw.
 */
export function toKnownRoleId(role: unknown): RoleId {
  return typeof role === 'string' && Object.prototype.hasOwnProperty.call(ROLE_WORKSPACES, role) ? (role as RoleId) : 'restricted';
}

export function roleIdToUserRole(roleId: RoleId): UserRole {
  switch (roleId) {
    case 'admin':
      return 'owner';
    case 'hr':
      // HR is a specialized function and must NEVER become owner!
      return 'hr';
    case 'medical_plugin':
      // Medical plugin is a module entitlement, NOT owner privilege!
      return 'salesperson';
    case 'accountant':
      return 'accountant';
    case 'buyer':
      return 'buyer';
    case 'warehouse':
      return 'warehouse';
    case 'sales':
      return 'salesperson';
    case 'restricted':
    default:
      return 'restricted';
  }
}

export const ROLE_WORKSPACES: Record<RoleId, RoleWorkspaceConfig> = {
  buyer: {
    role: 'buyer',
    titleFa: 'میز کار مسئول خرید',
    homeRoute: '/pods/buyer-warehouse',
    hiddenModules: ['payroll', 'journal_close', 'medical_records'],
    navItems: [
      { id: 'pod', labelFa: 'گروه خرید و انبار', route: '/pods/buyer-warehouse', primaryActionLabelFa: 'اسکن فاکتور خرید' },
      { id: 'po', labelFa: 'سفارش و مقایسه', route: '/purchasing', primaryActionLabelFa: 'سفارش جدید' },
      { id: 'vendors', labelFa: 'تامین‌کنندگان', route: '/parties/vendors', primaryActionLabelFa: 'ثبت تامین‌کننده' },
    ],
  },
  warehouse: {
    role: 'warehouse',
    titleFa: 'میز کار انباردار',
    homeRoute: '/warehouse/receipts',
    hiddenModules: ['payroll', 'sales_crm', 'tax_filing'],
    navItems: [
      { id: 'receipts', labelFa: 'رسیدهای ورودی', route: '/warehouse/receipts', primaryActionLabelFa: 'تایید رسید انبار' },
      { id: 'pod', labelFa: 'گروه خرید و انبار', route: '/pods/buyer-warehouse', primaryActionLabelFa: 'بررسی فاکتور ارسالی' },
      { id: 'count', labelFa: 'انبارگردانی و بارکد', route: '/warehouse/count', primaryActionLabelFa: 'اسکن بارکد' },
    ],
  },
  sales: {
    role: 'sales',
    titleFa: 'میز کار فروشنده',
    homeRoute: '/sales/quotes',
    hiddenModules: ['payroll', 'warehouse_count', 'journal_close'],
    navItems: [
      { id: 'quotes', labelFa: 'پیش‌فاکتور و فروش', route: '/sales/quotes', primaryActionLabelFa: 'فاکتور جدید' },
      { id: 'customers', labelFa: 'مشتریان من', route: '/parties/customers', primaryActionLabelFa: 'مشتری جدید' },
      { id: 'targets', labelFa: 'تارگت و پورسانت', route: '/sales/performance', primaryActionLabelFa: 'گزارش عملکرد' },
    ],
  },
  accountant: {
    role: 'accountant',
    titleFa: 'میز کار حسابدار',
    homeRoute: '/accounting/queue',
    hiddenModules: ['medical_records'],
    navItems: [
      { id: 'queue', labelFa: 'صف تایید اسناد', route: '/accounting/queue', primaryActionLabelFa: 'ثبت سند' },
      { id: 'reconcile', labelFa: 'مغایرت و چک', route: '/checks/reconcile', primaryActionLabelFa: 'مغایرت‌گیری' },
      { id: 'payroll', labelFa: 'تایید حقوق', route: '/hr/payroll', primaryActionLabelFa: 'بررسی فیش‌ها' },
    ],
  },
  hr: {
    role: 'hr',
    titleFa: 'میز کار منابع انسانی',
    homeRoute: '/hr/attendance',
    hiddenModules: ['sales_crm', 'warehouse_count'],
    navItems: [
      { id: 'attendance', labelFa: 'حضور و شیفت', route: '/hr/attendance', primaryActionLabelFa: 'ثبت تردد' },
      { id: 'payroll', labelFa: 'حقوق و مساعده', route: '/hr/payroll', primaryActionLabelFa: 'اجرای دوره حقوق' },
    ],
  },
  admin: {
    role: 'admin',
    titleFa: 'فرماندهی مدیر کل',
    homeRoute: '/director/exceptions',
    digestMode: 'executive_exceptions',
    hiddenModules: [],
    navItems: [
      { id: 'exceptions', labelFa: 'انحراف‌ها و تاییدها', route: '/director/exceptions', primaryActionLabelFa: 'تسک جدید' },
      { id: 'team', labelFa: 'عملکرد و شیفت تیم', route: '/director/team', primaryActionLabelFa: 'تخصیص وظیفه' },
      { id: 'pods', labelFa: 'اتاق‌های همکاری', route: '/pods', primaryActionLabelFa: 'مشاهده گروه‌ها' },
    ],
  },
  medical_plugin: {
    role: 'medical_plugin',
    titleFa: 'افزونه کلینیک و مصرفی',
    homeRoute: '/plugins/medical',
    hiddenModules: ['payroll', 'journal_close', 'user_admin'],
    navItems: [
      { id: 'consumables', labelFa: 'مصرفی و انقضا', route: '/plugins/medical', primaryActionLabelFa: 'ثبت مصرف' },
    ],
  },
  restricted: {
    role: 'restricted',
    titleFa: 'دسترسی محدود',
    homeRoute: '/work/my-desk',
    hiddenModules: ['payroll', 'sales_crm', 'warehouse_count', 'journal_close', 'user_admin', 'medical_records'],
    navItems: [
      { id: 'desk', labelFa: 'میز کار محدود', route: '/work/my-desk', primaryActionLabelFa: 'مشاهده وضعیت' },
    ],
  },
};

export const ROLE_WORKSPACE_CONFIGS = ROLE_WORKSPACES;

export const DEFAULT_SHIFT_WINDOW: ShiftWindow = {
  daysOfWeek: [0, 1, 2, 3, 4, 5], // Sat .. Thu
  startTime: '08:00',
  endTime: '20:00',
  timezone: 'Asia/Tehran',
};

export function hasPayrollAccess(roleId: RoleId, policy?: UserPolicy | null): boolean {
  if (policy && !policy.active) return false;
  if (roleId === 'admin' || roleId === 'hr') return true;
  if (roleId === 'accountant') return policy?.canAccessPayroll === true;
  return false;
}

export function createDefaultUserPolicy(
  user: { id: string; name: string; role: UserRole },
  allWarehouseIds: string[] = ['wh_default']
): UserPolicy {
  const roleId = userRoleToRoleId(user.role);
  const warehouseList = allWarehouseIds.length > 0 ? allWarehouseIds : ['wh_default'];
  const allGroups = ['hospital', 'clinic', 'pharmacy', 'doctor_office', 'distributor', 'wholesale', 'retail'];

  switch (roleId) {
    case 'admin':
      return {
        userId: user.id,
        fullName: user.name,
        role: 'admin',
        active: true,
        shift: { daysOfWeek: [0, 1, 2, 3, 4, 5, 6], startTime: '00:00', endTime: '23:59', timezone: 'Asia/Tehran' },
        approvalLimitRial: 100_000_000_000,
        allowedWarehouseIds: warehouseList,
        allowedCustomerGroupIds: allGroups,
        canOverrideAfterHours: true,
        canAccessPayroll: true,
      };
    case 'accountant':
      return {
        userId: user.id,
        fullName: user.name,
        role: 'accountant',
        active: true,
        shift: { ...DEFAULT_SHIFT_WINDOW },
        approvalLimitRial: 50_000_000_000,
        allowedWarehouseIds: warehouseList,
        allowedCustomerGroupIds: allGroups,
        canOverrideAfterHours: false,
        requiresSecondApproverAboveRial: 5_000_000_000,
        canAccessPayroll: false,
      };
    case 'hr':
      return {
        userId: user.id,
        fullName: user.name,
        role: 'hr',
        active: true,
        shift: { ...DEFAULT_SHIFT_WINDOW },
        approvalLimitRial: 10_000_000_000,
        allowedWarehouseIds: [],
        allowedCustomerGroupIds: [],
        canOverrideAfterHours: false,
        canAccessPayroll: true,
      };
    case 'sales':
      return {
        userId: user.id,
        fullName: user.name,
        role: 'sales',
        active: true,
        shift: { ...DEFAULT_SHIFT_WINDOW },
        approvalLimitRial: 2_000_000_000,
        allowedWarehouseIds: warehouseList,
        allowedCustomerGroupIds: allGroups,
        commissionRatePct: 2.5,
        monthlyTargetRial: 5_000_000_000,
        canOverrideAfterHours: false,
        requiresSecondApproverAboveRial: 1_000_000_000,
        canAccessPayroll: false,
      };
    case 'buyer':
      return {
        userId: user.id,
        fullName: user.name,
        role: 'buyer',
        active: true,
        shift: { ...DEFAULT_SHIFT_WINDOW },
        approvalLimitRial: 3_000_000_000,
        allowedWarehouseIds: warehouseList,
        allowedCustomerGroupIds: allGroups,
        canOverrideAfterHours: false,
        requiresSecondApproverAboveRial: 1_500_000_000,
        canAccessPayroll: false,
      };
    case 'restricted':
      return {
        userId: user.id,
        fullName: user.name,
        role: 'restricted',
        active: true,
        shift: { ...DEFAULT_SHIFT_WINDOW },
        approvalLimitRial: 0,
        allowedWarehouseIds: [],
        allowedCustomerGroupIds: [],
        canOverrideAfterHours: false,
        canAccessPayroll: false,
      };
    case 'warehouse':
    default:
      return {
        userId: user.id,
        fullName: user.name,
        role: roleId,
        active: true,
        shift: { ...DEFAULT_SHIFT_WINDOW },
        approvalLimitRial: 1_000_000_000,
        allowedWarehouseIds: warehouseList,
        allowedCustomerGroupIds: [],
        canOverrideAfterHours: false,
        canAccessPayroll: false,
      };
  }
}

const WEEKDAY_TO_SAT_INDEX: Record<string, number> = {
  Sat: 0,
  Sun: 1,
  Mon: 2,
  Tue: 3,
  Wed: 4,
  Thu: 5,
  Fri: 6,
};

function parseMinutes(hhmm: string): number {
  const [hStr, mStr] = hhmm.split(':');
  const h = Math.max(0, Math.min(23, Number.parseInt(hStr || '0', 10) || 0));
  const m = Math.max(0, Math.min(59, Number.parseInt(mStr || '0', 10) || 0));
  return h * 60 + m;
}

// Constructing Intl.DateTimeFormat is expensive; reuse one per timezone.
// Invalid timezones throw in the constructor and are never cached.
const SHIFT_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function getShiftFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = SHIFT_FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    SHIFT_FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/**
 * Whether the person is inside their working hours, said beside the page name. Nothing for hours that cover every
 * day from midnight to midnight. The hours stand in parentheses: the bar separates its parts with a dot, and a dot
 * beside a Persian number reads as a zero.
 */
export function shiftWordsFa(shift: Pick<ShiftWindow, 'startTime' | 'endTime' | 'daysOfWeek'>, inShift: boolean): string {
  const wholeDay = parseMinutes(shift.startTime) === 0 && (/^24/.test(shift.endTime) || parseMinutes(shift.endTime) >= 23 * 60 + 59);
  if (wholeDay && shift.daysOfWeek.length >= 7) return '';
  const hour = (time: string) => toPersianDigits(time.replace(/^0(\d)/, '$1'));
  return `${inShift ? 'در شیفت' : 'خارج از شیفت'} (${hour(shift.startTime)} تا ${hour(shift.endTime)})`;
}

export function isWithinShiftWindow(shift: ShiftWindow, nowDate: Date = new Date()): boolean {
  try {
    const formatter = getShiftFormatter(shift.timezone || 'Asia/Tehran');
    const parts = formatter.formatToParts(nowDate);
    const weekdayStr = parts.find((p) => p.type === 'weekday')?.value ?? 'Sat';
    const hourStr = parts.find((p) => p.type === 'hour')?.value ?? '12';
    const minStr = parts.find((p) => p.type === 'minute')?.value ?? '00';

    const dayIdx = WEEKDAY_TO_SAT_INDEX[weekdayStr] ?? 0;
    if (!shift.daysOfWeek.includes(dayIdx)) {
      return false;
    }
    const currentMin = (Number.parseInt(hourStr, 10) % 24) * 60 + (Number.parseInt(minStr, 10) || 0);
    const startMin = parseMinutes(shift.startTime);
    const endMin = parseMinutes(shift.endTime);
    if (endMin >= startMin) {
      return currentMin >= startMin && currentMin <= endMin;
    }
    return currentMin >= startMin || currentMin <= endMin;
  } catch {
    // A shift that cannot be checked is closed; people allowed after hours are not affected.
    return false;
  }
}

/** Roles whose work is limited to the warehouses assigned to them: with none, they see and post nothing. */
export const WAREHOUSE_ROLES: ReadonlySet<RoleId> = new Set<RoleId>(['warehouse', 'buyer', 'sales', 'medical_plugin']);

export function evaluateActionPolicy(params: {
  policy: UserPolicy;
  amountRial?: number;
  /** `null` says this work has no warehouse; `undefined` means it was not stated and is refused. */
  warehouseId?: string | null;
  isWithinShift: boolean;
  action: 'create_draft' | 'handoff_to_pod' | 'approve_posting';
}): { allowed: boolean; reasonFa?: string; requiresEscalation?: boolean } {
  const { policy, amountRial = 0, warehouseId, isWithinShift, action } = params;

  if (!policy.active) {
    return { allowed: false, reasonFa: 'حساب کاربری غیرفعال است.' };
  }
  if (!isWithinShift && !policy.canOverrideAfterHours) {
    return { allowed: false, reasonFa: 'خارج از ساعت شیفت مجاز است؛ نیاز به تایید مدیر دارید.' };
  }
  const requiresWarehouseScope =
    policy.role !== 'admin' && policy.role !== 'accountant' && policy.role !== 'hr';
  if (requiresWarehouseScope && warehouseId !== null) {
    if (policy.allowedWarehouseIds.length === 0) {
      return { allowed: false, reasonFa: 'هیچ انباری به این کاربر تخصیص داده نشده است.' };
    }
    if (!warehouseId || !policy.allowedWarehouseIds.includes(warehouseId)) {
      return { allowed: false, reasonFa: 'این انبار نامشخص است یا در محدوده دسترسی فردی شما نیست.' };
    }
  }
  // Admin and accountant work across every warehouse (same rule as the effective permission scope),
  // so a stale warehouse list in their policy never blocks them.
  // The owner has no ceiling: there is nobody above them to refer the document to.
  if (action === 'approve_posting' && policy.role !== 'admin' && amountRial > policy.approvalLimitRial) {
    return {
      allowed: false,
      requiresEscalation: true,
      reasonFa: 'مبلغ از سقف تایید فردی بیشتر است و به صف مدیر/حسابدار ارجاع می‌شود.',
    };
  }
  return { allowed: true };
}

export interface PolicyEvaluationInput {
  policy: UserPolicy;
  amountRial?: number;
  /** `null` says this work has no warehouse; `undefined` means it was not stated and is refused. */
  warehouseId?: string | null;
  customerGroupId?: string;
  action?: 'create_draft' | 'handoff_to_pod' | 'approve_posting';
  nowDate?: Date;
}

export interface PolicyEvaluationResult {
  allowed: boolean;
  requiresSecondApprover: boolean;
  requiresEscalation?: boolean;
  reasonFa?: string;
}

export function evaluateUserPolicyAction(input: PolicyEvaluationInput): PolicyEvaluationResult {
  const { policy, amountRial, warehouseId, customerGroupId, action = 'approve_posting', nowDate } = input;
  const withinShift = isWithinShiftWindow(policy.shift, nowDate);
  const core = evaluateActionPolicy({
    policy,
    amountRial,
    warehouseId,
    isWithinShift: withinShift,
    action,
  });

  if (!core.allowed) {
    return {
      allowed: false,
      requiresSecondApprover: Boolean(core.requiresEscalation),
      requiresEscalation: core.requiresEscalation,
      reasonFa: core.reasonFa,
    };
  }

  if (
    customerGroupId &&
    policy.role !== 'admin' &&
    policy.role !== 'accountant' &&
    (policy.allowedCustomerGroupIds.length === 0 ||
      !policy.allowedCustomerGroupIds.includes(customerGroupId))
  ) {
    return {
      allowed: false,
      requiresSecondApprover: false,
      reasonFa: 'دسترسی به این گروه مشتری در سیاست کاربری شما مجاز نیست.',
    };
  }

  const requiresSecondApprover =
    typeof amountRial === 'number' &&
    typeof policy.requiresSecondApproverAboveRial === 'number' &&
    policy.requiresSecondApproverAboveRial > 0 &&
    amountRial > policy.requiresSecondApproverAboveRial;

  return {
    allowed: true,
    requiresSecondApprover,
  };
}

export function buildPodHandoffFromOcr(params: {
  pod: WorkPod;
  draft: OcrDocumentDraft;
  buyerUserId: string;
  targetWarehouseUserId: string;
  nowJalali: string;
}): { ok: boolean; errorFa?: string; item?: PodHandoffItem } {
  const { pod, draft, buyerUserId, targetWarehouseUserId, nowJalali } = params;

  const lowConfidenceFields: string[] = [];
  if (draft.vendorOrPartyName.confidence < 0.85 && !draft.vendorOrPartyName.verified) {
    lowConfidenceFields.push('vendorOrPartyName');
  }
  if (draft.issueDateJalali.confidence < 0.85 && !draft.issueDateJalali.verified) {
    lowConfidenceFields.push('issueDateJalali');
  }
  if (draft.totalAmountRial.confidence < 0.85 && !draft.totalAmountRial.verified) {
    lowConfidenceFields.push('totalAmountRial');
  }

  if (lowConfidenceFields.length > 0) {
    return {
      ok: false,
      errorFa: 'برخی فیلدهای OCR اطمینان پایین دارند؛ ابتدا در حالت بازبینی تایید کنید.',
    };
  }

  const item: PodHandoffItem = {
    id: `handoff_${Date.now()}`,
    podId: pod.id,
    kind: 'purchase_invoice',
    titleFa: `فاکتور خرید ${draft.vendorOrPartyName.value} (${draft.totalAmountRial.value.toLocaleString('fa-IR')} ریال)`,
    stage: 'handed_off',
    createdByUserId: buyerUserId,
    assignedToUserId: targetWarehouseUserId,
    amountRial: draft.totalAmountRial.value,
    trace: draft.trace,
    lowConfidenceFields: [],
    createdAtJalali: nowJalali,
    updatedAtJalali: nowJalali,
  };

  return { ok: true, item };
}

export function buildOcrDocumentDraft(
  item: OcrReviewItem,
  verifiedKeys: string[] = item.verifiedFields ?? []
): OcrDocumentDraft {
  const verifiedSet = new Set(verifiedKeys);
  const partyMeta = item.fields.find((f) => f.key === 'partyName');
  const dateMeta = item.fields.find((f) => f.key === 'issueDateIso');
  const totalMeta = item.fields.find((f) => f.key === 'grandTotalRial' || f.key === 'totalAmountRial');
  const refMeta = item.fields.find((f) => f.key === 'sayadId' || f.key === 'referenceCode');

  const lineMinConfidence =
    item.lines.length > 0 ? Math.min(...item.lines.map((l) => l.confidence)) : 1;

  const partyConf = partyMeta?.confidence ?? 0.9;
  const dateConf = dateMeta?.confidence ?? 0.9;
  const totalConf = Math.min(totalMeta?.confidence ?? 0.9, lineMinConfidence);

  const toBbox = (box?: { x: number; y: number; w: number; h: number }): [number, number, number, number] | undefined =>
    box ? [box.x, box.y, box.w, box.h] : undefined;

  const vendorOrPartyName: OcrFieldExtraction<string> = {
    value: item.partyName,
    confidence: partyConf,
    bbox: toBbox(partyMeta?.box),
    verified: partyConf >= 0.85 || verifiedSet.has('partyName'),
  };

  const issueDateJalali: OcrFieldExtraction<string> = {
    value: jalaliDateLabel(item.issueDateIso || todayIsoDate()),
    confidence: dateConf,
    bbox: toBbox(dateMeta?.box),
    verified: dateConf >= 0.85 || verifiedSet.has('issueDateIso'),
  };

  const computedSumRial =
    item.computedCheck?.grandTotalRial ??
    item.extractedTotalRial ??
    item.lines.reduce((s, l) => s + Math.round(l.qty * l.unitPriceRial), 0);

  const totalAmountRial: OcrFieldExtraction<number> = {
    value: computedSumRial,
    confidence: totalConf,
    bbox: toBbox(totalMeta?.box),
    verified: totalConf >= 0.85 || verifiedSet.has('totalAmountRial') || verifiedSet.has('lines'),
  };

  const referenceCode: OcrFieldExtraction<string> | undefined = refMeta
    ? {
        value: String(refMeta.value),
        confidence: refMeta.confidence,
        bbox: toBbox(refMeta.box),
        verified: refMeta.confidence >= 0.85 || verifiedSet.has(refMeta.key),
      }
    : undefined;

  const requiresManualLock =
    [vendorOrPartyName.confidence, issueDateJalali.confidence, totalAmountRial.confidence, referenceCode?.confidence ?? 1].some(
      (c) => c < 0.85
    ) &&
    (!vendorOrPartyName.verified ||
      !issueDateJalali.verified ||
      !totalAmountRial.verified ||
      (referenceCode ? !referenceCode.verified : false));

  const trace: DocumentSourceTrace = {
    sourceType: item.kind === 'command_draft' ? 'manual' : 'photo',
    sourceId: item.id,
    fileName: item.title,
    confidence: Math.min(vendorOrPartyName.confidence, issueDateJalali.confidence, totalAmountRial.confidence),
    extractedAtJalali: jalaliDateLabel(item.createdAt.slice(0, 10)),
  };

  return {
    draftId: item.id,
    docType: item.kind === 'check_photo' ? 'sayad_check' : 'purchase_invoice',
    trace,
    vendorOrPartyName,
    issueDateJalali,
    totalAmountRial,
    referenceCode,
    requiresManualLock,
  };
}

/**
 * Which parts of a photographed document the reviewer really changed. A value sent back as it was read
 * is not a review: a doubtful part counts only when it differs from what the photo gave.
 * Rows count when every doubtful row (or, with none, any row) has a new quantity or price, or rows were added or removed.
 */
export function ocrFieldsChangedByReviewer(
  item: OcrReviewItem,
  edits: {
    partyId?: string;
    issueDateIso?: string;
    lines?: Array<{ qty: number; unitPriceRial: number }>;
  }
): string[] {
  const changed: string[] = [];
  if (edits.partyId && edits.partyId !== (item.partyId ?? '')) changed.push('partyName');
  if (edits.issueDateIso && edits.issueDateIso !== (item.issueDateIso ?? '')) changed.push('issueDateIso');
  const lines = edits.lines;
  if (Array.isArray(lines) && lines.length > 0) {
    const numbersDiffer = (index: number) =>
      lines[index]?.qty !== item.lines[index].qty || lines[index]?.unitPriceRial !== item.lines[index].unitPriceRial;
    const doubtful = item.lines.map((line, index) => (line.confidence < 0.85 ? index : -1)).filter((index) => index >= 0);
    const rowsChanged =
      lines.length !== item.lines.length ||
      (doubtful.length > 0 ? doubtful.every(numbersDiffer) : item.lines.some((_, index) => numbersDiffer(index)));
    if (rowsChanged) changed.push('lines', 'totalAmountRial');
  }
  return changed;
}

export interface ComputePayrollRunInput {
  id: string;
  periodJalali: string;
  employees: EmployeeRecord[];
  adjustmentsByEmployee?: Record<
    string,
    {
      overtimePayRial?: number;
      commissionRial?: number;
      advanceDeductionRial?: number;
      loanDeductionRial?: number;
      applyInsuranceEstimate?: boolean;
      costCenterId?: string;
    }
  >;
}

/**
 * What a payroll line really holds back from the pay: insurance first, then the advance, then the loan.
 * No more can be held back than the pay there is; what is owed beyond that stays owed.
 */
export function payrollHeldBack(line: Omit<PayrollLine, 'employeeId' | 'employeeName' | 'costCenterId'>): {
  taxAndInsuranceRial: number;
  advanceRial: number;
  loanRial: number;
} {
  const gross = line.baseSalaryRial + line.overtimePayRial + line.commissionRial;
  let left = Math.max(0, gross - line.netPayableRial);
  const take = (wanted: number) => {
    const part = Math.min(wanted, left);
    left -= part;
    return part;
  };
  return {
    taxAndInsuranceRial: take(line.taxAndInsuranceEstimateRial),
    advanceRial: take(line.advanceDeductionRial),
    loanRial: take(line.loanDeductionRial),
  };
}

export const PAYROLL_STATUS_FA: Record<PayrollRun['status'], string> = {
  draft: 'پیش‌نویس',
  accountant_review: 'در انتظار بررسی حسابدار',
  approved: 'تأییدشده',
  batch_paid: 'پرداخت‌شده',
  posted: 'ثبت‌شده در دفتر',
  reversed: 'برگردانده‌شده',
};

const PERIOD_FILLER_WORDS = new Set(['ماه', 'سال', 'حقوق', 'لیست', 'دوره']);
const plainLetters = (text: string) => normalizePersianText(text).replace(/آ/g, 'ا');
const MONTH_BY_NAME = new Map(JALALI_MONTH_NAMES.map((name, index) => [plainLetters(name), index + 1]));

/** The one year and month a payroll period names, in digits («۱۴۰۵/۹», "1405-09") or words («دی ۱۴۰۵»); null when it does not name exactly one. */
export function parsePayrollPeriod(period: string): { year: number; month: number } | null {
  const text = plainLetters(String(period ?? ''));
  const digits = /^(\d{4})\s?[/\-.]\s?(\d{1,2})(?:\s?[/\-.]\s?\d{1,2})?$/.exec(text);
  let year = Number(digits?.[1]);
  let month = Number(digits?.[2]);
  if (!digits) {
    const words = text
      .split(' ')
      .map((w) => (w.length > 3 && w.endsWith('ماه') ? w.slice(0, -3) : w))
      .filter((w) => !PERIOD_FILLER_WORDS.has(w));
    const numbers = words.filter((w) => /^\d{4}$/.test(w));
    const names = words.filter((w) => MONTH_BY_NAME.has(w));
    if (words.length !== 2 || numbers.length !== 1 || names.length !== 1) return null;
    year = Number(numbers[0]);
    month = MONTH_BY_NAME.get(names[0])!;
  }
  return year >= 1300 && year < 1500 && month >= 1 && month <= 12 ? { year, month } : null;
}

/** One spelling for a payroll period, so «۱۴۰۵/۹», "1405-09" and «آذر ۱۴۰۵» are the same month. Text that names no month is only trimmed. */
export function payrollPeriodKey(period: string): string {
  const read = parsePayrollPeriod(period);
  return read ? `${read.year}/${String(read.month).padStart(2, '0')}` : normalizePersianText(String(period ?? ''));
}

/** The period as people say it: «دی ۱۴۰۵». Old text that names no month is shown as it was written. */
export function payrollPeriodLabel(period: string): string {
  const read = parsePayrollPeriod(period);
  return read ? `${JALALI_MONTH_NAMES[read.month - 1]} ${toPersianDigits(read.year)}` : period;
}

export function computePayrollRun(input: ComputePayrollRunInput): PayrollRun {
  const activeEmployees = input.employees.filter((e) => e.status === 'active');
  const lines: PayrollLine[] = activeEmployees.map((emp) => {
    const adj = input.adjustmentsByEmployee?.[emp.id] ?? {};
    const baseSalaryRial = assertNonNegativeRial(emp.baseSalaryRial, 'حقوق پایه');
    const overtimePayRial = assertNonNegativeRial(adj.overtimePayRial ?? 0, 'اضافه‌کار');
    const commissionRial = assertNonNegativeRial(adj.commissionRial ?? 0, 'پورسانت');
    const advanceDeductionRial = assertNonNegativeRial(
      adj.advanceDeductionRial ?? emp.advancesRial ?? 0,
      'کسر مساعده'
    );
    const loanDeductionRial = assertNonNegativeRial(adj.loanDeductionRial ?? 0, 'کسر وام');
    const applyIns = adj.applyInsuranceEstimate !== false;
    // Standard 7% employee social security estimate (explicitly flagged in policyDisclaimerFa)
    const taxAndInsuranceEstimateRial = applyIns ? applyBasisPoints(baseSalaryRial, 700) : 0;

    const gross = baseSalaryRial + overtimePayRial + commissionRial;
    const totalDeductions = advanceDeductionRial + loanDeductionRial + taxAndInsuranceEstimateRial;
    const netPayableRial = Math.max(0, gross - totalDeductions);

    return {
      employeeId: emp.id,
      employeeName: emp.fullName,
      baseSalaryRial,
      overtimePayRial,
      commissionRial,
      advanceDeductionRial,
      loanDeductionRial,
      taxAndInsuranceEstimateRial,
      netPayableRial,
      costCenterId: adj.costCenterId || 'cc_main',
    };
  });

  return {
    id: input.id,
    periodJalali: input.periodJalali,
    status: 'draft',
    policyDisclaimerFa: DEFAULT_POLICY_DISCLAIMER_FA,
    lines,
  };
}

export interface ParsedNaturalPolicyCommand {
  userId: string;
  fullName: string;
  patch: Partial<UserPolicy>;
  summaryFa: string;
}

export interface PolicyCommandReading {
  command?: ParsedNaturalPolicyCommand;
  /** An access rule was meant, but this part of it could not be read. */
  problemFa?: string;
}

const ROLE_WORDS: Array<{ words: RegExp; role: UserPolicy['role']; titleFa: string }> = [
  { words: /^(مدیر|مالک)$/, role: 'admin', titleFa: 'مدیر' },
  { words: /^حسابدار$/, role: 'accountant', titleFa: 'حسابدار' },
  { words: /^(مسئول خرید|خریدار|تامین)$/, role: 'buyer', titleFa: 'مسئول خرید' },
  { words: /^انباردار$/, role: 'warehouse', titleFa: 'انباردار' },
  { words: /^فروشنده$/, role: 'sales', titleFa: 'فروشنده' },
  { words: /^منابع انسانی$/, role: 'hr', titleFa: 'منابع انسانی' },
];

/** Words an access rule is made of. Anything else beside a name is taken as part of a name. */
const RULE_WORDS = new Set(
  ('را رو از به تا با در بر برای فقط هم و که کن کنید کنم بکن شود بشود باشد نباشد است بده بدهید بگذار بذار بزار ببند ببر ' +
    'سقف تایید شیفت پورسانت تارگت هدف ماهانه روزانه غیر فعال غیرفعال خارج محدود انبار انبارهای دسترسی ثبت حساب کاربری فروش خرید ' +
    'اقای اقا خانم خانوم جناب سرکار دکتر مهندس حاج کاربر همکار جدید تازه بیشتر کمتر مبلغ حداکثر ممنوع مجاز ازاد باز قطع ' +
    'صبح عصر ساعت درصد تومان تومن ریال هزار میلیون میلیارد مدیر مالک حسابدار مسئول خریدار تامین انباردار فروشنده منابع انسانی').split(' ')
);
const isRuleWord = (word: string | undefined) => word === undefined || RULE_WORDS.has(word) || word in WORD_NUMBERS || word === 'نیم' || /^[\d.:٪%-]+$/.test(word);

const ruleText = (input: string): string =>
  normalizePersianText(toAsciiDigits(input))
    .replace(/[أإآ]/g, 'ا')
    .replace(/(\d)[٫/](?=\d)/g, '$1.')
    .replace(/(\d)[٬,،](?=\d{3}(?!\d))/g, '$1')
    .replace(/[،؛!؟?«»()"]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Where these words stand one after another in the sentence, or -1. */
function wordsAt(sentence: string[], words: string[], from = 0): number {
  for (let i = from; i + words.length <= sentence.length; i += 1) {
    if (words.every((word, k) => sentence[i + k] === word)) return i;
  }
  return -1;
}

/**
 * Who the rule is for. A part of a name counts only when it can be one person and no other name stands beside it:
 * «علی احمدی» is never read as «علی رضایی», and «رضایی» is never read as «رضا».
 */
function policyPerson(sentence: string[], policies: UserPolicy[]): { person?: UserPolicy; problemFa: string } {
  const unknown = { problemFa: 'نام این همکار پیدا نشد. نام را همان‌طور که در فهرست کاربران است بنویسید.' };
  const standsAlone = (at: number, length: number) => isRuleWord(sentence[at - 1]) && isRuleWord(sentence[at + length]);
  const among = (found: UserPolicy[]) =>
    found.length === 1
      ? { person: found[0], problemFa: '' }
      : { problemFa: `نام را کامل بنویسید: ${found.map((p) => p.fullName).join(' یا ')}؟` };

  const names = policies.map((policy) => ({ policy, parts: ruleText(policy.fullName).split(' ').filter(Boolean) })).filter((n) => n.parts.length > 0);
  const whole = names.filter(({ parts }) => wordsAt(sentence, parts) >= 0);
  if (whole.length > 0) {
    const longest = Math.max(...whole.map((n) => n.parts.length));
    const fits = whole.filter((n) => n.parts.length === longest && standsAlone(wordsAt(sentence, n.parts), longest));
    return fits.length > 0 ? among(fits.map((n) => n.policy)) : unknown;
  }

  const part = names.filter(({ parts }) => [parts[0], parts.slice(1).join(' ')].some((name) => {
    const words = name.split(' ').filter(Boolean);
    const at = words.length > 0 && name.length >= 2 ? wordsAt(sentence, words) : -1;
    return at >= 0 && standsAlone(at, words.length);
  }));
  if (part.length > 0) return among(part.map((n) => n.policy));
  // A word that is neither a rule word nor a known name is a name this business does not have.
  if (names.some(({ parts }) => parts.some((name) => name.length >= 2 && sentence.includes(name) && !isRuleWord(name)))) return unknown;

  for (const { words, role, titleFa } of ROLE_WORDS) {
    const at = sentence.findIndex((word, i) => words.test(word) || words.test(`${word} ${sentence[i + 1] ?? ''}`));
    if (at < 0) continue;
    const length = words.test(sentence[at]) ? 1 : 2;
    if (!standsAlone(at, length)) return unknown;
    const holders = policies.filter((p) => p.role === role);
    return holders.length > 0 ? among(holders) : { problemFa: `کاربری با نقش «${titleFa}» ندارید.` };
  }
  return { problemFa: 'نام همکار را هم بنویسید.' };
}

/** An amount with its unit. «سقف ۵۰۰» could be toman, thousands or millions, so a bare number is not read. */
function ruleAmountRial(part: string): number | null {
  if (/(هزار|میلیون|ملیون|میلیارد|ملیارد)/.test(part)) {
    const toman = parsePersianSpokenAmountToman(part);
    return toman === null ? null : toman * 10;
  }
  const exact = /(?<![\d.])(\d+) ?(تومان|تومن|ریال)/.exec(part);
  const rial = exact ? Number(exact[1]) * (exact[2] === 'ریال' ? 1 : 10) : NaN;
  return Number.isSafeInteger(rial) ? rial : null;
}

/**
 * Deterministic Persian governance parser: converts commands like
 * «سقف تایید سارا را ۵ میلیون تومان کن» or «شیفت فروشنده را ۸ تا ۱۶ کن»
 * into an explicit UserPolicy patch preview ready for owner confirmation. A rule that is understood only in part
 * is refused with the reason: what somebody may approve is never set from a guess (SHL-02).
 */
export function readPolicyCommand(
  rawText: string,
  policies: UserPolicy[],
  warehouses: Array<{ id: string; name: string }> = []
): PolicyCommandReading {
  const norm = ruleText(rawText);
  if (norm.length < 6 || policies.length === 0) return {};
  if (!/(سقف|شیفت|پورسانت|تارگت|هدف|فعال|محدود|انبار|دسترسی|تایید)/.test(norm)) return {};

  const { person: target, problemFa } = policyPerson(norm.split(' '), policies);
  if (!target) return { problemFa };

  const patch: Partial<UserPolicy> = {};
  const summaries: string[] = [];
  const afterHours = /خارج از شیفت/.test(norm);
  // Each number belongs to the word before it: «انبار ۲ سقف ۱۰ میلیون» has a warehouse and a limit.
  const parts = norm.replace(/خارج از شیفت/g, ' ').split(/(?=(?:^| )(?:سقف|شیفت|پورسانت|تارگت|هدف|انبار|انبارهای)(?: |$))/).map((part) => part.trim());
  const partOf = (word: RegExp) => parts.find((part) => word.test(part));

  const limit = partOf(/^سقف/);
  if (limit !== undefined) {
    const rial = ruleAmountRial(limit);
    if (rial === null) return { problemFa: 'مبلغ سقف خوانده نشد. عدد و واحد را پس از «سقف» بنویسید، مثل «سقف ۵ میلیون تومان».' };
    patch.approvalLimitRial = rial;
    summaries.push(`سقف تأیید: ${formatNumberFa(Math.round(rial / 10))} تومان`);
  }

  const shift = partOf(/^شیفت/);
  if (shift !== undefined) {
    const range = shift.match(/(\d{1,2})(?::(\d{2}))? ?(?:تا|-|الی) ?(\d{1,2})(?::(\d{2}))?/);
    const [sH, sM, eH, eM] = range ? [range[1], range[2] ?? '0', range[3], range[4] ?? '0'].map(Number) : [NaN, NaN, NaN, NaN];
    if (!range || sH > 23 || eH > 23 || sM > 59 || eM > 59) return { problemFa: 'ساعت شیفت خوانده نشد. آن را مثل «شیفت ۸ تا ۱۶» بنویسید.' };
    const clock = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
    patch.shift = { ...target.shift, startTime: clock(sH, sM), endTime: clock(eH, eM), timezone: 'Asia/Tehran' };
    summaries.push(`شیفت: ${clock(sH, sM)} تا ${clock(eH, eM)} تهران`);
  }

  const commission = partOf(/^پورسانت/);
  if (commission !== undefined) {
    const pct = Number(commission.match(/\d+(?:\.\d+)?/)?.[0] ?? NaN);
    if (!(pct >= 0 && pct <= 100)) return { problemFa: 'درصد پورسانت خوانده نشد. عددی از ۰ تا ۱۰۰ بنویسید.' };
    patch.commissionRatePct = pct;
    summaries.push(`پورسانت: ${pct}٪`);
  }

  const goal = partOf(/^(تارگت|هدف)/);
  if (goal !== undefined) {
    const rial = ruleAmountRial(goal);
    if (rial === null) return { problemFa: 'مبلغ هدف خوانده نشد. عدد و واحد را پس از «هدف» بنویسید، مثل «هدف ۹۰۰ میلیون تومان».' };
    patch.monthlyTargetRial = rial;
    summaries.push(`هدف ماهانه: ${formatNumberFa(Math.round(rial / 10))} تومان`);
  }

  const off = /غیر ?فعال/.test(norm);
  if (afterHours) {
    if (off || /(ببند|نباشد|ممنوع|قطع)/.test(norm)) {
      patch.canOverrideAfterHours = false;
      summaries.push('ثبت خارج از شیفت: ممنوع');
    } else if (/(باز|فعال|مجاز|ازاد)/.test(norm)) {
      patch.canOverrideAfterHours = true;
      summaries.push('ثبت خارج از شیفت: مجاز');
    }
  } else if (off) {
    patch.active = false;
    summaries.push('حساب کاربری: غیرفعال');
  } else if (/فعال/.test(norm)) {
    patch.active = true;
    summaries.push('حساب کاربری: فعال');
  }

  if (warehouses.length > 0 && /(^| )(انبار|انبارهای|محدود|فقط)( |$)/.test(norm)) {
    const sentence = norm.split(' ');
    const named = warehouses.filter((w) => wordsAt(sentence, ruleText(w.name).split(' ')) >= 0);
    if (named.length > 0) {
      patch.allowedWarehouseIds = named.map((w) => w.id);
      summaries.push(`محدود به انبار: ${named.map((w) => w.name).join(' و ')}`);
    } else if (/(^| )(انبار|انبارهای)( |$)/.test(norm)) {
      return { problemFa: 'این انبار پیدا نشد. نام آن را همان‌طور که در فهرست انبارهاست بنویسید.' };
    }
  }

  if (Object.keys(patch).length === 0) return {};
  return {
    command: {
      userId: target.userId,
      fullName: target.fullName,
      patch,
      summaryFa: `به‌روزرسانی سیاست «${target.fullName}» — ${summaries.join(' · ')}`,
    },
  };
}

export function parseNaturalPolicyCommand(
  rawText: string,
  policies: UserPolicy[],
  warehouses: Array<{ id: string; name: string }> = []
): ParsedNaturalPolicyCommand | null {
  return readPolicyCommand(rawText, policies, warehouses).command ?? null;
}

export interface ApprovalFatigueResult {
  triggered: boolean;
  countInWindow: number;
  reasonFa?: string;
}

/**
 * Approval Fatigue guardrail: warns the user to pause and double-check when confirming
 * 3 or more high-risk documents within a short 3-minute window.
 */
export function checkApprovalFatigue(params: {
  recentTimestampsMs: number[];
  nowMs?: number;
  windowMs?: number;
  maxBeforeWarn?: number;
  isHighRisk?: boolean;
}): ApprovalFatigueResult {
  const {
    recentTimestampsMs,
    nowMs = Date.now(),
    windowMs = 180_000,
    maxBeforeWarn = 3,
    isHighRisk = true,
  } = params;

  const countInWindow = recentTimestampsMs.filter((ts) => nowMs - ts <= windowMs && ts <= nowMs).length;
  if (isHighRisk && countInWindow >= maxBeforeWarn) {
    return {
      triggered: true,
      countInWindow,
      reasonFa: `شما در ۳ دقیقه گذشته ${countInWindow.toLocaleString('fa-IR')} سند پرریسک را پشت‌سرهم تأیید کرده‌اید. برای جلوگیری از خطای تأیید سریع (Approval Fatigue)، لطفاً مبالغ و طرف‌حساب این سند را یک بار دیگر بررسی کنید.`,
    };
  }
  return { triggered: false, countInWindow };
}

