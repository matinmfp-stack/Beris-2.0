/** What a person reads for the codes kept in purchasing, settlement, support and return records. */
const WORDS: Record<string, [fa: string, en: string]> = {
  // purchasing
  draft: ['پیش‌نویس', 'Draft'],
  pending_approval: ['منتظر تأیید', 'Awaiting approval'],
  approved: ['تأییدشده', 'Approved'],
  rejected: ['ردشده', 'Rejected'],
  converted: ['سفارش شد', 'Ordered'],
  ordered: ['سفارش داده شد', 'Ordered'],
  partially_received: ['بخشی رسیده', 'Partly received'],
  received: ['کامل رسیده', 'Fully received'],
  cancelled: ['لغوشده', 'Cancelled'],
  qc_pending: ['منتظر کنترل کیفیت', 'Awaiting quality check'],
  posted: ['ثبت‌شده', 'Posted'],
  reversed: ['برگردان‌شده', 'Reversed'],
  // settlement methods
  cash: ['نقد', 'Cash'],
  bank: ['بانک', 'Bank'],
  bank_transfer: ['انتقال بانکی', 'Bank transfer'],
  pos: ['کارت‌خوان', 'Card terminal'],
  check: ['چک', 'Cheque'],
  cheque: ['چک', 'Cheque'],
  mixed: ['ترکیبی', 'Mixed'],
  // support and returns
  open: ['باز', 'Open'],
  in_progress: ['در حال بررسی', 'In progress'],
  resolved: ['حل‌شده', 'Resolved'],
  closed: ['بسته', 'Closed'],
  critical: ['بحرانی', 'Critical'],
  high: ['فوری', 'High'],
  medium: ['متوسط', 'Medium'],
  low: ['عادی', 'Low'],
  quarantined: ['وارد قرنطینه شد', 'Sent to quarantine'],
};

/** An unknown code is shown as it is: a strange word is better than a missing one. */
export function statusWord(t: (fa: string, en: string) => string, code: string): string {
  const word = WORDS[code];
  return word ? t(...word) : code;
}
