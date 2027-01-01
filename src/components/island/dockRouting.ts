import type { RoleId } from '../../engine/osContracts.ts';

export type DockInputChannel = 'text' | 'voice' | 'image' | 'file';

export interface DockSmartRoute {
  id: 'purchase' | 'sales' | 'accounting' | 'warehouse' | 'hr' | 'work_center' | 'general';
  labelFa: string;
  labelEn: string;
  scopeFa: string;
  scopeEn: string;
  docHintFa: string;
  docHintEn: string;
  accent: string;
  pillar: 'home' | 'work_center' | 'business_space' | 'ai_workforce';
  subTarget?: string;
  /** True when the routed item stays scoped strictly to that role/department rather than everyone. */
  scopedToRole: boolean;
}

const ROUTES: Record<DockSmartRoute['id'], DockSmartRoute> = {
  purchase: {
    id: 'purchase',
    labelFa: 'خرید و تأمین',
    labelEn: 'Purchasing',
    scopeFa: 'اختصاصی بخش خرید',
    scopeEn: 'Purchasing only',
    docHintFa: 'فاکتور یا پیش‌فاکتور خرید',
    docHintEn: 'Purchase invoice or quote',
    accent: '#b45309',
    pillar: 'business_space',
    subTarget: 'purchases',
    scopedToRole: true,
  },
  sales: {
    id: 'sales',
    labelFa: 'فروش و مشتریان',
    labelEn: 'Sales',
    scopeFa: 'اختصاصی بخش فروش',
    scopeEn: 'Sales only',
    docHintFa: 'فاکتور یا سفارش فروش',
    docHintEn: 'Sales invoice or order',
    accent: '#1d4ed8',
    pillar: 'business_space',
    subTarget: 'sales',
    scopedToRole: true,
  },
  accounting: {
    id: 'accounting',
    labelFa: 'مالی و حسابداری',
    labelEn: 'Accounting',
    scopeFa: 'اختصاصی بخش مالی',
    scopeEn: 'Finance only',
    docHintFa: 'سند، چک یا صورت‌حساب',
    docHintEn: 'Entry, cheque or statement',
    accent: '#9a3412',
    pillar: 'business_space',
    subTarget: 'accountant',
    scopedToRole: true,
  },
  warehouse: {
    id: 'warehouse',
    labelFa: 'انبار و موجودی',
    labelEn: 'Warehouse',
    scopeFa: 'اختصاصی بخش انبار',
    scopeEn: 'Warehouse only',
    docHintFa: 'رسید ورود/خروج یا کالا',
    docHintEn: 'Stock receipt or item',
    accent: '#0f766e',
    pillar: 'business_space',
    subTarget: 'inventory',
    scopedToRole: true,
  },
  hr: {
    id: 'hr',
    labelFa: 'منابع انسانی',
    labelEn: 'People & HR',
    scopeFa: 'محرمانه پرسنلی',
    scopeEn: 'HR confidential',
    docHintFa: 'مدرک یا درخواست پرسنلی',
    docHintEn: 'HR record or request',
    accent: '#6d28d9',
    pillar: 'business_space',
    subTarget: 'hr_assets',
    scopedToRole: true,
  },
  work_center: {
    id: 'work_center',
    labelFa: 'مرکز کار',
    labelEn: 'Work Center',
    scopeFa: 'صف کارهای شما',
    scopeEn: 'Your queue',
    docHintFa: 'وظیفه یا درخواست کاری',
    docHintEn: 'Task or work request',
    accent: '#4338ca',
    pillar: 'work_center',
    subTarget: 'inbox',
    scopedToRole: true,
  },
  general: {
    id: 'general',
    labelFa: 'هوش مصنوعی بریس',
    labelEn: 'Beris AI',
    scopeFa: 'دسترسی کامل مجاز',
    scopeEn: 'Full permitted access',
    docHintFa: 'سؤال، فرمان یا تحلیل',
    docHintEn: 'Question, command or analysis',
    accent: '#0d9488',
    pillar: 'ai_workforce',
    scopedToRole: false,
  },
};

function detectFromText(raw: string): DockSmartRoute['id'] | null {
  const t = raw.trim();
  if (!t) return null;
  if (/(فاکتور\s*خرید|خرید\s*از|تأمین|تامین|پیش.?فاکتور\s*خرید|سفارش\s*خرید|بخر|پرفرما)/.test(t)) return 'purchase';
  if (/(فاکتور\s*فروش|فروش\s*به|بفروش|مشتری|پیش.?فاکتور\s*فروش|سفارش\s*فروش|مطالبات|پورسانت)/.test(t)) return 'sales';
  if (/(چک|صیادی|حسابدار|دفتر\s*کل|سود\s*و\s*زیان|تراز|مالیات|سند\s*مالی|تسویه|پرداخت|دریافت|مغایرت|بانک|هزینه)/.test(t)) return 'accounting';
  if (/(انبار|موجودی|کاردکس|رسید\s*کالا|حواله|شمارش|انبارگردانی|قفسه)/.test(t)) return 'warehouse';
  if (/(حقوق|دستمزد|مرخصی|پرسنل|کارمند|استخدام|بیمه|حضور|شیفت)/.test(t)) return 'hr';
  if (/(وظیفه|تسک|یادآور|تأیید|تایید|جلسه|پیگیری)/.test(t)) return 'work_center';
  return null;
}

function detectFromActiveSection(pillar?: string, subTarget?: string): DockSmartRoute['id'] | null {
  if (subTarget === 'purchases' || subTarget === 'ocr' || subTarget === 'review') return 'purchase';
  if (subTarget === 'sales' || subTarget === 'parties') return 'sales';
  if (subTarget === 'checks' || subTarget === 'accountant' || subTarget === 'finance') return 'accounting';
  if (subTarget === 'inventory' || subTarget === 'warehouse') return 'warehouse';
  if (subTarget === 'hr_assets') return 'hr';
  if (pillar === 'work_center') return 'work_center';
  return null;
}

function defaultRouteForRole(roleId: RoleId): DockSmartRoute['id'] {
  switch (roleId) {
    case 'buyer': return 'purchase';
    case 'sales': return 'sales';
    case 'accountant': return 'accounting';
    case 'warehouse':
    case 'medical_plugin': return 'warehouse';
    case 'hr': return 'hr';
    case 'restricted': return 'work_center';
    default: return 'general';
  }
}

/**
 * Smart role- and context-aware routing for text, voice, image, and file input in the bottom dock.
 * Ensures an invoice or record sent by a buyer, salesperson, accountant, or warehouse clerk
 * is scoped clearly to their department instead of broadcast to everyone.
 */
export function resolveDockSmartRoute(params: {
  roleId: RoleId;
  query?: string;
  activePillar?: string;
  activeSubTarget?: string;
  channel?: DockInputChannel;
}): DockSmartRoute {
  const { roleId, query = '', activePillar, activeSubTarget, channel = 'text' } = params;

  // Non-admin specialized roles keep their own department boundary on images/files by default
  // so an uploaded invoice always routes strictly to that role's queue.
  const textMatch = detectFromText(query);
  if (roleId !== 'admin') {
    if (channel === 'image' || channel === 'file') {
      return ROUTES[defaultRouteForRole(roleId)];
    }
    if (textMatch) {
      // Allow explicit keyword match only if it stays compatible, else fall back to role's own home
      const roleDefault = defaultRouteForRole(roleId);
      if (textMatch === roleDefault || textMatch === 'work_center') return ROUTES[textMatch];
      return ROUTES[roleDefault];
    }
    return ROUTES[defaultRouteForRole(roleId)];
  }

  // Admin can route intelligently across all departments based on text, then active page
  if (textMatch) return ROUTES[textMatch];
  const sectionMatch = detectFromActiveSection(activePillar, activeSubTarget);
  if (sectionMatch) return ROUTES[sectionMatch];
  return ROUTES.general;
}
