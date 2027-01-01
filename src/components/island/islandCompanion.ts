import { toPersianDigits } from '../../engine/persian.ts';

export type IslandModuleId = 'now' | 'timer' | 'files' | 'calendar' | 'customize';
export type IslandAuraStyle = 'calm' | 'siri_soft' | 'siri_vivid';

export interface IslandPersonalEvent {
  id: string;
  dateKey: string; // YYYY-MM-DD (local date)
  time?: string;   // optional HH:MM
  title: string;
  done?: boolean;
  createdAtIso: string;
}

export interface IslandModulePreferences {
  enabledModules: {
    timer: boolean;
    files: boolean;
    calendar: boolean;
    companion: boolean;
  };
  auraStyle: IslandAuraStyle;
}

export const DEFAULT_ISLAND_MODULE_PREFS: IslandModulePreferences = {
  enabledModules: {
    timer: true,
    files: true,
    calendar: true,
    companion: true,
  },
  auraStyle: 'siri_soft',
};

export interface CompanionPrompt {
  id: string;
  labelFa: string;
  labelEn: string;
  promptFa: string;
  promptEn: string;
}

export function getLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatTodayLabel(now: Date, isEn: boolean): string {
  try {
    if (isEn) {
      return new Intl.DateTimeFormat('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
      }).format(now);
    }
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
    }).format(now);
  } catch {
    return getLocalDateKey(now);
  }
}

export function getGreeting(now: Date, userName: string | undefined, isEn: boolean): string {
  const hour = now.getHours();
  const cleanName = (userName ?? '').trim().split(/\s+/)[0] || '';
  const nameSuffix = cleanName ? (isEn ? `, ${cleanName}` : ` ${cleanName}`) : '';
  if (hour >= 5 && hour < 12) {
    return isEn ? `Good morning${nameSuffix}` : `صبح بخیر${nameSuffix}`;
  }
  if (hour >= 12 && hour < 17) {
    return isEn ? `Good afternoon${nameSuffix}` : `ظهر بخیر${nameSuffix}`;
  }
  if (hour >= 17 && hour < 21) {
    return isEn ? `Good evening${nameSuffix}` : `عصر بخیر${nameSuffix}`;
  }
  return isEn ? `Good night${nameSuffix}` : `شب بخیر${nameSuffix}`;
}

export function getSectionAccent(pillar?: string, subTarget?: string): string {
  if (subTarget === 'checks' || subTarget === 'accountant' || pillar === 'accounting') return '#f5c06b';
  if (subTarget === 'inventory' || subTarget === 'warehouse') return '#5eead4';
  if (subTarget === 'purchases' || subTarget === 'ocr' || subTarget === 'review') return '#fbbf24';
  if (subTarget === 'sales' || subTarget === 'parties') return '#7cb8ff';
  if (subTarget === 'hr_assets' || pillar === 'hr') return '#c4b5fd';
  if (pillar === 'work_center') return '#8ab4ff';
  if (pillar === 'ai_workforce') return '#93c5fd';
  return '#6ee7d4';
}

export function getContextualCompanionPrompts(pillar?: string, subTarget?: string): CompanionPrompt[] {
  if (subTarget === 'sales' || subTarget === 'parties') {
    return [
      {
        id: 'sales_today',
        labelFa: 'خلاصه فروش امروز',
        labelEn: 'Today’s sales summary',
        promptFa: 'خلاصه فروش امروز و مقایسه با میانگین اخیر را کوتاه بگو.',
        promptEn: 'Give a brief summary of today’s sales compared to recent average.',
      },
      {
        id: 'sales_due',
        labelFa: 'مطالبات نزدیک سررسید',
        labelEn: 'Upcoming receivables',
        promptFa: 'فاکتورها و چک‌های دریافتنی نزدیک سررسید را فهرست کن.',
        promptEn: 'List receivables and cheques due soon.',
      },
    ];
  }
  if (subTarget === 'purchases' || subTarget === 'review' || subTarget === 'ocr') {
    return [
      {
        id: 'purchase_pending',
        labelFa: 'مغایرت‌های خرید',
        labelEn: 'Purchase mismatches',
        promptFa: 'مغایرت‌های خرید یا فاکتورهای نیازمند بررسی را خلاصه کن.',
        promptEn: 'Summarize purchase mismatches or invoices needing review.',
      },
      {
        id: 'purchase_due',
        labelFa: 'تعهدات نزدیک به تأمین‌کنندگان',
        labelEn: 'Upcoming payables',
        promptFa: 'بدهی‌ها و موعدهای پرداخت نزدیک به تأمین‌کنندگان را نشان بده.',
        promptEn: 'Show upcoming payments due to suppliers.',
      },
    ];
  }
  if (subTarget === 'inventory' || subTarget === 'warehouse') {
    return [
      {
        id: 'stock_low',
        labelFa: 'اقلام رو به اتمام',
        labelEn: 'Low stock items',
        promptFa: 'کالاهایی که موجودی‌شان کم است یا نیاز به سفارش مجدد دارند را بگو.',
        promptEn: 'List items that are low in stock or need reordering.',
      },
      {
        id: 'stock_moves',
        labelFa: 'گردش امروز انبار',
        labelEn: 'Today’s stock movements',
        promptFa: 'خلاصه ورود و خروج‌های اخیر انبار را گزارش بده.',
        promptEn: 'Summarize recent warehouse movements.',
      },
    ];
  }
  if (subTarget === 'checks' || subTarget === 'accountant' || pillar === 'accounting') {
    return [
      {
        id: 'fin_cheques',
        labelFa: 'چک‌های این هفته',
        labelEn: 'This week’s cheques',
        promptFa: 'چک‌های دریافتی و پرداختی سررسید این هفته را خلاصه کن.',
        promptEn: 'Summarize cheques due this week.',
      },
      {
        id: 'fin_anomalies',
        labelFa: 'بررسی ناهنجاری‌های مالی',
        labelEn: 'Check financial anomalies',
        promptFa: 'اگر ناهنجاری یا عدد غیرعادی در اسناد ثبت‌شده وجود دارد گزارش کن.',
        promptEn: 'Report any anomalies in posted financial documents.',
      },
    ];
  }
  return [
    {
      id: 'general_brief',
      labelFa: 'گزارش کوتاه امروز',
      labelEn: 'Today’s quick brief',
      promptFa: 'یک جمع‌بندی کوتاه از وضعیت امروز کسب‌وکار و کارهای مهم من بده.',
      promptEn: 'Give a short brief of today’s business status and my top items.',
    },
    {
      id: 'general_tasks',
      labelFa: 'کارهای در صف تأیید',
      labelEn: 'Pending priorities',
      promptFa: 'چه موارد یا تأییدهایی امروز منتظر رسیدگی من هستند؟',
      promptEn: 'What items or approvals are waiting for my attention today?',
    },
  ];
}

export function findNextTodayEvent(
  items: readonly IslandPersonalEvent[],
  now: Date
): { event: IslandPersonalEvent; minutesUntil: number | null } | null {
  const todayKey = getLocalDateKey(now);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  const todayPending = items.filter((item) => item.dateKey === todayKey && !item.done);
  if (todayPending.length === 0) return null;

  const withTime = todayPending
    .map((event) => {
      if (!event.time || !/^\d{2}:\d{2}$/.test(event.time)) return { event, minutes: null as number | null };
      const [h, m] = event.time.split(':').map(Number);
      return { event, minutes: h * 60 + m };
    })
    .sort((a, b) => {
      if (a.minutes === null && b.minutes === null) return 0;
      if (a.minutes === null) return 1;
      if (b.minutes === null) return -1;
      return a.minutes - b.minutes;
    });

  // Prefer the soonest upcoming timed event within 120 minutes, else any timed event today
  const soon = withTime.find((entry) => entry.minutes !== null && entry.minutes >= nowMinutes - 10 && entry.minutes - nowMinutes <= 180);
  if (soon && soon.minutes !== null) {
    return { event: soon.event, minutesUntil: Math.max(0, soon.minutes - nowMinutes) };
  }
  const upcoming = withTime.find((entry) => entry.minutes !== null && entry.minutes >= nowMinutes);
  if (upcoming && upcoming.minutes !== null) {
    return { event: upcoming.event, minutesUntil: upcoming.minutes - nowMinutes };
  }
  return { event: withTime[0].event, minutesUntil: null };
}

export function formatMinutesLabel(minutes: number, isEn: boolean): string {
  if (minutes <= 0) return isEn ? 'Now' : 'همین الان';
  if (minutes < 60) {
    return isEn ? `in ${minutes}m` : `${toPersianDigits(minutes)} دقیقه دیگر`;
  }
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (m === 0) return isEn ? `in ${h}h` : `${toPersianDigits(h)} ساعت دیگر`;
  return isEn ? `in ${h}h ${m}m` : `${toPersianDigits(h)}س و ${toPersianDigits(m)}د`;
}

export function formatFileSize(bytes: number, isEn: boolean): string {
  if (bytes < 1024) return isEn ? `${bytes} B` : `${toPersianDigits(bytes)} بایت`;
  if (bytes < 1024 * 1024) {
    const kb = Math.max(1, Math.round(bytes / 1024));
    return isEn ? `${kb} KB` : `${toPersianDigits(kb)} کیلوبایت`;
  }
  const mb = (bytes / (1024 * 1024)).toFixed(1);
  return isEn ? `${mb} MB` : `${toPersianDigits(mb)} مگابایت`;
}
