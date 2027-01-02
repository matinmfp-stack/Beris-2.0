import { Copy } from 'lucide-react';
import { useState } from 'react';
import { overdueRial } from '../engine/accounting.ts';
import { formatToman } from '../engine/money.ts';
import type { Party, PartyBalanceSummary } from '../engine/types.ts';

export type ReminderChannel = 'sms' | 'bale' | 'eitaa';
export type ReminderTone = 'ملایم' | 'رسمی' | 'قاطع';

const CHANNELS: Array<{ id: ReminderChannel; label: string }> = [
  { id: 'sms', label: 'پیامک' },
  { id: 'bale', label: 'بله' },
  { id: 'eitaa', label: 'ایتا' },
];

function wording(name: string, balance: PartyBalanceSummary, tone: ReminderTone): string {
  const owed = formatToman(balance.netReceivableRial);
  if (tone === 'ملایم') {
    return `${name} عزیز، سلام و وقت بخیر. خواستم یادآوری کنم مانده حساب شما مبلغ ${owed} است. هر زمان امکان داشت هماهنگ بفرمایید. ممنون.`;
  }
  if (tone === 'قاطع') {
    return `${name} محترم، مبلغ ${formatToman(overdueRial(balance))} از مانده حساب شما از سررسید گذشته است. خواهشمند است حداکثر ظرف ۴۸ ساعت نسبت به تسویه یا اعلام وضعیت اقدام فرمایید.`;
  }
  return `${name} گرامی، با سلام. بدین‌وسیله یادآوری می‌گردد مانده حساب فعلی شما مبلغ ${owed} می‌باشد. لطفاً جهت هماهنگی تسویه اطلاع دهید.`;
}

interface DebtReminderProps {
  party: Pick<Party, 'id' | 'name' | 'phone'>;
  balance: PartyBalanceSummary;
  /** Keeps the text on the party's file. Sending it is up to the person: no message service is connected. */
  onSave: (channel: ReminderChannel, tone: ReminderTone, body: string) => Promise<void>;
  /** Where the form can be put away, a button for it stands beside saving. */
  onCancel?: () => void;
}

/** A debt reminder for one party. Another party starts afresh, so words written for one never reach another. */
export function DebtReminder(props: DebtReminderProps) {
  if (props.balance.netReceivableRial <= 0) {
    return (
      <p className="text-xs text-[var(--text-secondary)] pt-1">
        {props.party.name} به شما بدهی ندارد؛ یادآوری لازم نیست.
      </p>
    );
  }
  return <ReminderForm key={props.party.id} {...props} />;
}

function ReminderForm({ party, balance, onSave, onCancel }: DebtReminderProps) {
  const [chosenTone, setTone] = useState<ReminderTone>('رسمی');
  const [channel, setChannel] = useState<ReminderChannel>('sms');
  const [written, setWritten] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const isLate = overdueRial(balance) > 0;
  const tone = chosenTone === 'قاطع' && !isLate ? 'رسمی' : chosenTone;
  const body = written ?? wording(party.name, balance, tone);

  return (
    <div className="space-y-3 pt-1">
      <div className="text-sm font-semibold">متن یادآوری بدهی</div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-[var(--text-secondary)]">لحن پیام:</span>
          {(['ملایم', 'رسمی', 'قاطع'] as const).map((t) => (
            <button
              key={t}
              type="button"
              aria-pressed={tone === t}
              disabled={t === 'قاطع' && !isLate}
              title={t === 'قاطع' && !isLate ? 'چیزی از سررسید نگذشته است' : undefined}
              onClick={() => {
                setTone(t);
                setWritten(null);
              }}
              className={`min-h-11 lg:min-h-8 px-3.5 rounded-full text-[13px] font-medium border cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                tone === t
                  ? 'bg-[var(--brand-primary)] text-white border-[var(--brand-primary)]'
                  : 'border-[var(--border-hairline)] text-[var(--text-secondary)]'
              }`}
            >
              {t}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-[var(--text-secondary)]">با چه می‌فرستید:</span>
          {CHANNELS.map((ch) => (
            <button
              key={ch.id}
              type="button"
              aria-pressed={channel === ch.id}
              onClick={() => setChannel(ch.id)}
              className={`min-h-11 lg:min-h-8 px-3.5 rounded-full text-[13px] font-medium border cursor-pointer ${
                channel === ch.id
                  ? 'bg-[var(--brand-gold-soft)] text-[var(--brand-gold)] border-[var(--brand-gold)]'
                  : 'border-[var(--border-hairline)] text-[var(--text-secondary)]'
              }`}
            >
              {ch.label}
            </button>
          ))}
        </div>
      </div>

      <textarea
        rows={3}
        aria-label="متن یادآوری"
        value={body}
        onChange={(e) => setWritten(e.target.value)}
        className="w-full p-3 rounded-xl bg-[var(--bg-canvas)] border border-[var(--border-hairline)] text-sm"
      />

      <p className="text-xs text-[var(--text-secondary)]">
        بریس خودش پیام نمی‌فرستد. متن همین‌جا ثبت و کپی می‌شود تا خودتان آن را بفرستید.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={saving || body.trim().length < 2}
          onClick={async () => {
            setSaving(true);
            try {
              await onSave(channel, tone, body);
              setWritten(null);
            } finally {
              setSaving(false);
            }
          }}
          className="inline-flex items-center gap-2 min-h-11 px-5 rounded-full bg-[var(--brand-primary)] hover:bg-[var(--brand-primary-hover)] text-white text-sm font-medium cursor-pointer disabled:opacity-50"
        >
          <Copy className="w-4 h-4" />
          <span>ثبت و کپی متن</span>
        </button>
        {channel === 'sms' && party.phone && (
          <a
            href={`sms:${party.phone}?body=${encodeURIComponent(body)}`}
            className="inline-flex items-center min-h-11 px-4 rounded-full border border-[var(--border-hairline)] text-sm text-[var(--text-primary)]"
          >
            باز کردن در پیامک
          </a>
        )}
        {onCancel && (
          <button type="button" onClick={onCancel} className="min-h-11 cursor-pointer rounded-full px-4 text-sm font-medium text-[var(--text-secondary)]">
            انصراف
          </button>
        )}
      </div>
    </div>
  );
}
