import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { MessageCircle } from 'lucide-react';
import { useTalk, type TalkSession } from '../../contexts/TalkContext.tsx';
import { fetchApiJson } from '../../lib/apiClient.ts';
import { recordTalkWords } from '../../lib/conversationView.ts';
import { HttpJsonError } from '../../lib/http.ts';
import { recordNews, type RecordRow } from '../../lib/recordTalk.ts';
import type { RecordTalkInfo, RecordType } from '../../types/conversations.ts';
import { GlassSheet } from '../os/GlassPrimitives.tsx';
import { GroupConversation, type GroupConversationProps, type MessageWish } from './GroupConversation.tsx';
import { TalkBadge, TalkRows } from './TalkRows.tsx';

const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-50';
const NOTE = 'text-[13px] leading-6 text-[var(--text-secondary)]';

/**
 * What colleagues write about one record: a customer or supplier, an invoice, goods, a task. The server
 * gives it only to somebody who may see the record itself, and says which colleagues that is.
 */
export function RecordTalkBody({
  token,
  myUserId,
  type,
  id,
  talk,
  onRead,
  logClassName,
  goTo,
  onGoElsewhere,
}: {
  token: string;
  myUserId: string;
  type: RecordType;
  id: string;
  talk?: string;
  onRead?: () => void;
  logClassName?: string;
  /** The message to open this conversation on. */
  goTo?: MessageWish | null;
  /** Opens another conversation on one message, where the page around this one can. */
  onGoElsewhere?: GroupConversationProps['onGoElsewhere'];
}) {
  const [info, setInfo] = useState<RecordTalkInfo | null>(null);
  /** `closed`: the server does not give this person the conversation. `failed`: it did not come. */
  const [problem, setProblem] = useState<'closed' | 'failed' | null>(null);
  const [asked, setAsked] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setInfo(null);
    setProblem(null);
    fetchApiJson<RecordTalkInfo>({ url: `/api/conversations/record/${type}/${encodeURIComponent(id)}`, token, signal: controller.signal })
      .then((got) => {
        if (!controller.signal.aborted) setInfo(got);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setProblem(err instanceof HttpJsonError && err.status === 404 ? 'closed' : 'failed');
      });
    return () => controller.abort();
  }, [token, type, id, asked]);

  if (problem === 'closed') return <p role="alert" className={NOTE}>این گفت‌وگو برای شما باز نیست.</p>;
  if (problem === 'failed')
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className={`${NOTE} text-[var(--status-danger)]`}>گفت‌وگو نیامد.</p>
        <button type="button" onClick={() => setAsked((n) => n + 1)} className={QUIET_BUTTON}>
          تلاش دوباره
        </button>
      </div>
    );
  if (!info) return <p className={`${NOTE} p-8 text-center`}>گفت‌وگو می‌آید…</p>;
  return (
    <div className="space-y-3">
      <p className={NOTE}>{`هر همکاری که این ${info.what} را می‌بیند، این گفت‌وگو را هم می‌خواند.`}</p>
      <GroupConversation
        key={info.conversationId}
        token={token}
        conversationId={info.conversationId}
        myUserId={myUserId}
        people={info.people.filter((p) => p.active)}
        talk={talk}
        onRead={onRead}
        logClassName={logClassName}
        words={recordTalkWords(info.what)}
        goTo={goTo}
        onGoElsewhere={onGoElsewhere}
      />
    </div>
  );
}

/** What the way in says: the word, and what is new about this record for the person who is signed in. */
function TalkDoorWords({ session, type, id }: { session: TalkSession; type: RecordType; id: string }) {
  const news = recordNews(session.list, type, id);
  return (
    <>
      <MessageCircle className="size-4" aria-hidden />
      <span>گفت‌وگو</span>
      <TalkBadge unread={news.unread} mentions={news.mentions} />
    </>
  );
}

/**
 * The way into a record's conversation from the record's own screen. It shows what is new about this
 * record, and asks the server for nothing until it is pressed.
 */
export function RecordTalkButton({ type, id, label, className = QUIET_BUTTON }: { type: RecordType; id: string; label: string; className?: string }) {
  const session = useTalk();
  const [open, setOpen] = useState(false);
  if (!session) return null;
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`${className} inline-flex items-center justify-center gap-1.5`}>
        <TalkDoorWords session={session} type={type} id={id} />
      </button>
      {/*
        Drawn at the end of the page, not where the button is: a button on a card that sticks while the list
        scrolls would keep its sheet under the bar at the top. A closed sheet draws nothing, so the
        conversation is asked for only once it is open.
      */}
      {createPortal(
        <GlassSheet open={open} title={`گفت‌وگو دربارهٔ ${label}`} onClose={() => setOpen(false)}>
          <RecordTalkBody
            token={session.token}
            myUserId={session.myUserId}
            type={type}
            id={id}
            talk={session.talk}
            onRead={session.refresh}
            logClassName="max-h-[46dvh] min-h-[160px] sm:max-h-[calc(100dvh-15rem)]"
          />
        </GlassSheet>,
        document.body
      )}
    </>
  );
}

/**
 * The same way in for a record that is itself shown in a side panel: the conversation opens in place
 * under the button, so no sheet has to lie over the panel. Give it the record as its `key`.
 */
export function RecordTalkInline({ type, id }: { type: RecordType; id: string }) {
  const session = useTalk();
  const [open, setOpen] = useState(false);
  if (!session) return null;
  return (
    <section className="space-y-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${QUIET_BUTTON} inline-flex items-center justify-center gap-1.5`}>
        <TalkDoorWords session={session} type={type} id={id} />
      </button>
      {open && (
        <RecordTalkBody
          token={session.token}
          myUserId={session.myUserId}
          type={type}
          id={id}
          talk={session.talk}
          onRead={session.refresh}
          logClassName="max-h-[40dvh] min-h-[160px]"
        />
      )}
    </section>
  );
}

export const RECORD_TALKS_TITLE = 'گفت‌وگوهای مشتری، فاکتور، کالا و وظیفه';

/** The record conversations a person is told about, as a part of the groups page. */
export function RecordTalkList({ rows, chosenId, onPick }: { rows: readonly RecordRow[]; chosenId: string | null; onPick: (row: RecordRow) => void }) {
  return (
    <section aria-label={RECORD_TALKS_TITLE} className="soft-card space-y-1 p-2">
      <h3 className="px-3 pt-2 text-[13px] font-semibold text-[var(--text-secondary)]">{RECORD_TALKS_TITLE}</h3>
      <TalkRows rows={rows} chosenId={chosenId} onPick={onPick} />
    </section>
  );
}
