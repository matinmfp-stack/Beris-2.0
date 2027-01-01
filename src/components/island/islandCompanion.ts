export interface IslandPersonalEvent {
  id: string;
  dateKey: string; // YYYY-MM-DD (local date)
  time?: string;   // optional HH:MM
  title: string;
  done?: boolean;
  createdAtIso: string;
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
