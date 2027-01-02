import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Plus, Search, X } from 'lucide-react';
import { roleLabelFa } from '../../engine/auditText.ts';
import { formatNumberFa } from '../../engine/persian.ts';
import { createIdempotencyKey, fetchApiJson, mutateApiJson } from '../../lib/apiClient.ts';
import { summaryOfBookmark, type PlaceToOpen } from '../../lib/bookmarkView.ts';
import {
  GROUP_DRAFT_START,
  draftFromSuggestion,
  groupRows,
  newGroupBody,
  newGroupProblem,
  whoCanBeAdded,
  type GroupDraft,
  type GroupRow,
} from '../../lib/groupDesk.ts';
import { DIRECT_TALK_WORDS, talkTotals, type TalkTotals } from '../../lib/conversationView.ts';
import { directRows, type DirectRow } from '../../lib/directTalk.ts';
import { recordRows, type RecordRow } from '../../lib/recordTalk.ts';
import { useMediaQuery } from '../../lib/useMediaQuery.ts';
import { conversationIdOfSpace, type ConversationSummary, type PlacedMessage } from '../../types/conversations.ts';
import {
  SPACE_KIND_FA,
  SPACE_KIND_LINK,
  SPACE_ROLE_FA,
  SPACE_ROLES,
  type Space,
  type SpaceKind,
  type SpaceLinkType,
  type SpaceRole,
  type SpaceSetup,
  type SpaceSuggestion,
} from '../../types/spaces.ts';
import { ConfirmAction } from '../os/ConfirmAction.tsx';
import { GlassSheet } from '../os/GlassPrimitives.tsx';
import { DirectTalkList, NewDirectSheet } from './DirectTalks.tsx';
import { GroupConversation } from './GroupConversation.tsx';
import { MyBookmarksSheet } from './MyBookmarks.tsx';
import { RecordTalkBody, RecordTalkList } from './RecordTalks.tsx';
import { TalkBadge } from './TalkRows.tsx';
import { TalkSearchSheet } from './TalkSearch.tsx';

const QUIET_BUTTON = 'min-h-11 cursor-pointer rounded-full border border-[var(--border-control)] px-4 text-[13px] font-medium text-[var(--text-primary)] disabled:opacity-50';
const MAIN_BUTTON = 'min-h-11 cursor-pointer rounded-full bg-[var(--brand-primary)] px-5 text-[13px] font-semibold text-white disabled:opacity-50';
const FIELD = 'min-h-11 w-full rounded-2xl border border-[var(--border-control)] bg-[var(--bg-surface)] px-3.5 text-[14px] outline-none focus:border-[var(--brand-primary)]';
const CHIP = 'shrink-0 rounded-full px-2 py-0.5 text-[12px] font-medium';

const KIND_HINT: Record<SpaceKind, string> = {
  team: 'گروهی همیشگی از کسانی که کارشان یکی است.',
  department: 'یک واحد از کسب‌وکار، مثل مالی.',
  branch: 'همکاران یک شعبه.',
  warehouse: 'همکاران یک انبار.',
  project: 'برای یک کار مشخص که روزی تمام می‌شود.',
  temporary: 'برای چند روز؛ بعد بسته می‌شود.',
};
const PLACE_QUESTION: Record<SpaceLinkType, string> = { warehouse: 'برای کدام انبار؟', office: 'برای کدام شعبه؟', department: 'برای کدام واحد؟' };
const NO_SETUP: SpaceSetup = { colleagues: [], kinds: [], places: [], suggestions: [] };
/** Why somebody who reads a group has no box to write in it. */
const whyOnlyRead = (space: Space): string | undefined =>
  space.archivedAtIso !== null
    ? 'این گروه بسته شده است؛ گفت‌وگوی آن فقط خوانده می‌شود.'
    : space.my.role === 'follower'
      ? 'شما دنبال‌کنندهٔ این گروه هستید و فقط می‌خوانید.'
      : undefined;

const said = (err: unknown): string => (err instanceof Error && err.message ? err.message : 'انجام نشد. دوباره تلاش کنید.');

interface GroupsDeskProps {
  token: string;
  myUserId: string;
  /** Changes whenever the business's data was read again, so the groups are read again with it. */
  stamp: unknown;
  /** Something was done: the page says it. */
  onSaved: (message: string) => void;
  /** The group that is open, so the page can show what belongs to it. */
  onChoose?: (spaceId: string | null) => void;
  /** The person's own mark from the server's pulse: it moves when something is said in a group they read. */
  talk?: string;
  /** What is new in all of this person's groups together, each time it was read: the menu counts it. */
  onNews?: (totals: TalkTotals) => void;
}

/**
 * Work groups as a desk: the groups a person is in, the one that is open beside them, and a short sheet that makes
 * a new one. Who may do what is decided by the server; the buttons here only follow what it answered.
 */
export function GroupsDesk({ token, myUserId, stamp, onSaved, onChoose, talk, onNews }: GroupsDeskProps) {
  const onNewsRef = useRef(onNews);
  onNewsRef.current = onNews;
  const wide = useMediaQuery('(min-width: 1180px)');
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [setup, setSetup] = useState<SpaceSetup>(NO_SETUP);
  const [problem, setProblem] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [showClosed, setShowClosed] = useState(false);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [sheet, setSheet] = useState<'new' | 'edit' | null>(null);
  const [draft, setDraft] = useState<GroupDraft>(GROUP_DRAFT_START);
  const [sheetProblem, setSheetProblem] = useState<string | null>(null);
  const [cardProblem, setCardProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What is new for me in each group's conversation. */
  const [news, setNews] = useState<ReadonlyMap<string, { unread: number; mentions: number }>>(new Map());
  /** Which side of the open group is shown; another group opens on its conversation again. */
  const [sideOf, setSideOf] = useState<{ id: string | null; side: 'talk' | 'people' }>({ id: null, side: 'talk' });
  /** What I read outside any group: with one or a few colleagues, and about a customer, an invoice, goods or a task. */
  const [talks, setTalks] = useState<ConversationSummary[]>([]);
  /** The one of them that is open; while it is, no group is shown beside the list. */
  const [directId, setDirectId] = useState<string | null>(null);
  const [phoneDirectOpen, setPhoneDirectOpen] = useState(false);
  const [directSheet, setDirectSheet] = useState(false);
  /** The record conversation that is open; like a direct one, it takes the place of the group beside the list. */
  const [recordKey, setRecordKey] = useState<string | null>(null);
  const [phoneRecordOpen, setPhoneRecordOpen] = useState(false);
  /** The list of what I kept for myself, and a conversation opened from it that the list of conversations does not hold. */
  const [bookmarksOpen, setBookmarksOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  /** The message the reader asked to be taken to, and the conversation it was said in. Picking a conversation by hand lets it go. */
  const [wanted, setWanted] = useState<{ conversationId: string; seq: number; stamp: number } | null>(null);
  const wishCount = useRef(0);
  const goToIn = (conversationId: string) => (wanted?.conversationId === conversationId ? wanted : null);
  const [lent, setLent] = useState<ConversationSummary | null>(null);
  /** Moves when a bookmark was let go from the list, so an open conversation reads itself again. */
  const [letGo, setLetGo] = useState(0);
  const makeKey = useRef(createIdempotencyKey());

  const load = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [list, help] = await Promise.all([
          fetchApiJson<{ spaces: Space[] }>({ url: '/api/spaces', token, signal }),
          fetchApiJson<SpaceSetup>({ url: '/api/spaces/setup', token, signal }),
        ]);
        if (signal?.aborted) return;
        setSpaces(list.spaces ?? []);
        setSetup({ ...NO_SETUP, ...help });
        setProblem(null);
      } catch (err) {
        if (!signal?.aborted) setProblem(said(err));
      }
    },
    [token]
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load, stamp]);

  const loadNews = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const got = await fetchApiJson<{ conversations: ConversationSummary[] }>({ url: '/api/conversations', token, signal });
        if (signal?.aborted) return;
        const list = got.conversations ?? [];
        // What has no group has its own lists under the groups.
        setTalks(list.filter((c) => c.kind !== 'space'));
        setNews(new Map(list.flatMap((c) => (c.spaceId !== null ? [[c.spaceId, { unread: c.unread, mentions: c.mentions }] as const] : []))));
        onNewsRef.current?.(talkTotals(list));
      } catch {
        // The list of groups is right without the counts; they are asked again with the next thing said.
      }
    },
    [token]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadNews(controller.signal);
    return () => controller.abort();
  }, [loadNews, stamp, talk]);

  const view = useMemo(() => groupRows(spaces ?? [], typed), [spaces, typed]);
  const total = spaces?.length ?? 0;
  const closedShown = showClosed || (typed.trim() !== '' && view.open.length === 0);
  // On a wide screen a group is always open beside the list; on a phone only the one that was pressed.
  const chosen =
    (spaces ?? []).find((s) => s.id === chosenId) ?? (wide ? (view.open[0]?.space ?? (closedShown ? view.closed[0]?.space : undefined)) : undefined) ?? null;
  const chosenKey = chosen?.id ?? null;
  /** The server's list decides what is listed; a conversation opened from a bookmark joins it only while it is the open one. */
  const lentOpen = lent !== null && (lent.id === directId || lent.id === recordKey);
  const heard = useMemo(() => (lent && lentOpen && !talks.some((c) => c.id === lent.id) ? [...talks, lent] : talks), [talks, lent, lentOpen]);
  const allDirects = useMemo(() => directRows(heard, myUserId), [heard, myUserId]);
  const shownDirects = useMemo(() => directRows(heard, myUserId, typed), [heard, myUserId, typed]);
  const chosenDirect = allDirects.find((d) => d.id === directId) ?? null;
  const allRecords = useMemo(() => recordRows(heard), [heard]);
  const shownRecords = useMemo(() => recordRows(heard, typed), [heard, typed]);
  /** What an open conversation watches to read itself again: the person's mark, and a bookmark let go from the list. */
  const talkNow = letGo > 0 ? `${talk ?? ''}|${letGo}` : talk;
  const chosenRecord = allRecords.find((r) => r.id === recordKey) ?? null;
  /** A conversation outside the groups is open beside the list. */
  const aside = chosenDirect !== null || chosenRecord !== null;
  /** The conversation in the pane beside the lists: a search can be narrowed to it. On a phone nothing is open behind the search. */
  const hereId = !wide ? null : (chosenDirect?.id ?? chosenRecord?.id ?? (chosen ? conversationIdOfSpace(chosen.id) : null));
  const hereTitle = chosenDirect?.title ?? chosenRecord?.title ?? chosen?.name ?? '';
  const searchHere = useMemo(() => (hereId ? { id: hereId, title: hereTitle } : null), [hereId, hereTitle]);
  // What the page shows under the list follows the open group; on a phone, before any is pressed, the first of the list.
  const shownKey = chosenKey ?? view.open[0]?.space.id ?? null;
  useEffect(() => {
    setCardProblem(null);
  }, [chosenKey]);
  useEffect(() => {
    onChoose?.(shownKey);
    // The page is told when another group is to be shown, not on every drawing.
  }, [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const jobOf = useMemo(() => new Map(setup.colleagues.map((c) => [c.userId, roleLabelFa(c.role)] as const)), [setup.colleagues]);

  /** One change to a group: done, read again, and said; a refusal stays beside the people. */
  const change = async (run: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setCardProblem(null);
    try {
      await run();
      await load();
      onSaved(message);
    } catch (err) {
      setCardProblem(said(err));
      throw err;
    } finally {
      setBusy(false);
    }
  };
  const quietly = (work: Promise<unknown>) => void work.catch(() => {});

  const make = async (from: GroupDraft, onRefused: (reason: string) => void) => {
    const reason = newGroupProblem(from, setup);
    if (reason) return onRefused(reason);
    setBusy(true);
    try {
      const answer = await mutateApiJson<{ space: Space }>({ url: '/api/spaces', method: 'POST', token, body: newGroupBody(from), idempotencyKey: makeKey.current });
      makeKey.current = createIdempotencyKey();
      await load();
      setChosenId(answer.space.id);
      setSheet(null);
      onSaved(`گروه «${answer.space.name}» ساخته شد`);
    } catch (err) {
      onRefused(said(err));
    } finally {
      setBusy(false);
    }
  };

  const openNew = (from: GroupDraft = { ...GROUP_DRAFT_START, kind: setup.kinds.includes('project') ? 'project' : (setup.kinds[0] ?? 'project') }) => {
    setDraft(from);
    setSheetProblem(null);
    setSheet('new');
  };
  const openEdit = (space: Space) => {
    setDraft({ ...GROUP_DRAFT_START, name: space.name, purpose: space.purpose, kind: space.kind });
    setSheetProblem(null);
    setSheet('edit');
  };
  const pick = (space: Space) => {
    setWanted(null);
    setChosenId(space.id);
    setDirectId(null);
    setRecordKey(null);
    if (!wide) setPhoneOpen(true);
  };
  const pickDirect = (row: DirectRow) => {
    setWanted(null);
    setDirectId(row.id);
    setRecordKey(null);
    if (!wide) setPhoneDirectOpen(true);
  };
  const pickRecord = (row: RecordRow) => {
    setWanted(null);
    setRecordKey(row.id);
    setDirectId(null);
    if (!wide) setPhoneRecordOpen(true);
  };
  /** Opens a conversation, wherever it is, on one of its messages. The server named the place; it decides again when the conversation is asked for. */
  const openPlace = (kept: PlaceToOpen, seq: number) => {
    wishCount.current += 1;
    setWanted({ conversationId: kept.conversationId, seq, stamp: wishCount.current });
    if (kept.kind === 'space') {
      setSideOf({ id: kept.spaceId, side: 'talk' });
      setChosenId(kept.spaceId);
      setDirectId(null);
      setRecordKey(null);
      if (!wide) setPhoneOpen(true);
      // A group the page has not heard of yet: the groups are asked again, and it opens when they come.
      if (!(spaces ?? []).some((s) => s.id === kept.spaceId)) void load();
    } else {
      setLent(summaryOfBookmark(kept));
      setDirectId(kept.kind === 'direct' ? kept.conversationId : null);
      setRecordKey(kept.kind === 'record' ? kept.conversationId : null);
      if (!wide) (kept.kind === 'direct' ? setPhoneDirectOpen : setPhoneRecordOpen)(true);
    }
    setBookmarksOpen(false);
    setSearchOpen(false);
  };
  /** Opens the conversation a kept or found message was said in, on that message. */
  const openKept = (kept: PlacedMessage) => openPlace(kept, kept.message.seq);
  /** Follows a moved message: from the line it left to where it is, or from the message back to that line. */
  const follow = (place: PlaceToOpen & { seq: number }) => openPlace(place, place.seq);
  /** The conversation with these colleagues: the server gives the one they have, or a new one. */
  const startDirect = async (userIds: string[]) => {
    const got = await mutateApiJson<{ conversation: ConversationSummary }>({ url: '/api/conversations/direct', method: 'POST', token, body: { userIds } });
    const made = got.conversation;
    setWanted(null);
    setTalks((now) => (now.some((c) => c.id === made.id) ? now.map((c) => (c.id === made.id ? made : c)) : [made, ...now]));
    setDirectId(made.id);
    setRecordKey(null);
    setDirectSheet(false);
    if (!wide) setPhoneDirectOpen(true);
  };

  const row = ({ space, about, mine }: GroupRow) => {
    const isChosen = wide && !aside && chosen?.id === space.id;
    const fresh = news.get(space.id);
    return (
      <li
        key={space.id}
        aria-current={isChosen ? 'true' : undefined}
        onClick={() => pick(space)}
        className={`flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors ${
          isChosen ? 'bg-[var(--brand-primary-soft)]' : 'hover:bg-[var(--bg-surface-muted)]'
        }`}
      >
        <div className="min-w-0 flex-1">
          <button
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              pick(space);
            }}
            className="block max-w-full cursor-pointer truncate text-start text-[14px] font-semibold"
          >
            {space.name}
          </button>
          <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{about}</div>
        </div>
        {fresh && <TalkBadge unread={fresh.unread} mentions={fresh.mentions} />}
        <span className={`${CHIP} text-[var(--text-secondary)] ${space.my.role ? 'bg-[var(--bg-surface-muted)]' : 'border border-dashed border-[var(--border-control)]'}`}>
          {mine}
        </span>
      </li>
    );
  };

  const cardBody = (space: Space) => {
    const open = space.archivedAtIso === null;
    const manage = space.my.mayManage && open;
    const addable = manage ? whoCanBeAdded(space, setup.colleagues) : [];
    const path = `/api/spaces/${space.id}`;
    const setMember = (userId: string, role: SpaceRole, message: string) =>
      quietly(change(() => mutateApiJson({ url: `${path}/members/${userId}`, method: 'PUT', token, body: { role } }), message));
    return (
      <div className="space-y-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`${CHIP} bg-[var(--brand-primary-soft)] text-[var(--brand-primary)]`}>{SPACE_KIND_FA[space.kind]}</span>
            {!open && <span className={`${CHIP} bg-[var(--bg-surface-muted)] text-[var(--text-secondary)]`}>بسته شده</span>}
            {space.linked && space.linked.name !== space.name && (
              <span className="text-[12px] text-[var(--text-secondary)]">{`وصل به ${space.linked.name}`}</span>
            )}
          </div>
          {space.purpose && <p className="text-[13px] leading-6 text-[var(--text-secondary)]">{space.purpose}</p>}
        </div>

        {!space.my.mayRead && (
          <div className="space-y-2 rounded-2xl bg-[var(--bg-surface-muted)] p-3 text-[13px] leading-6">
            <p>عضو این گروه نیستید. می‌توانید آن را مرتب کنید، ولی آنچه در گروه گفته می‌شود را فقط اعضا می‌بینند.</p>
            {open && (
              <button type="button" disabled={busy} onClick={() => setMember(myUserId, 'member', 'به گروه پیوستید')} className={QUIET_BUTTON}>
                پیوستن به گروه
              </button>
            )}
          </div>
        )}

        <div className="space-y-2">
          <h4 className="text-[13px] font-semibold text-[var(--text-secondary)] tabular-nums">{`اعضا (${formatNumberFa(space.members.length)})`}</h4>
          <ul aria-label="اعضای گروه" className="space-y-1">
            {space.members.map((m) => (
              <li key={m.userId} className="flex min-h-11 items-center gap-2 rounded-2xl px-1">
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[14px] font-medium">{m.userId === myUserId ? `${m.name} (شما)` : m.name}</div>
                  <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)]">
                    {[jobOf.get(m.userId), m.active ? '' : 'حساب غیرفعال'].filter(Boolean).join('، ')}
                  </div>
                </div>
                {manage ? (
                  <select
                    aria-label={`جای ${m.name} در گروه`}
                    value={m.role}
                    disabled={busy}
                    onChange={(e) => setMember(m.userId, e.target.value as SpaceRole, `${m.name} ${SPACE_ROLE_FA[e.target.value as SpaceRole]} شد`)}
                    className="min-h-11 max-w-[9rem] cursor-pointer rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[13px] sm:min-h-9"
                  >
                    {SPACE_ROLES.map((r) => (
                      <option key={r} value={r}>{SPACE_ROLE_FA[r]}</option>
                    ))}
                  </select>
                ) : (
                  <span className="shrink-0 text-[12px] text-[var(--text-secondary)]">{SPACE_ROLE_FA[m.role]}</span>
                )}
                {manage && m.userId !== myUserId && (
                  <button
                    type="button"
                    aria-label={`برداشتن ${m.name} از گروه`}
                    disabled={busy}
                    onClick={() => quietly(change(() => mutateApiJson({ url: `${path}/members/${m.userId}`, method: 'DELETE', token }), `${m.name} از گروه برداشته شد`))}
                    className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full text-[var(--text-secondary)] hover:bg-[var(--bg-surface-muted)] disabled:opacity-50 sm:size-9"
                  >
                    <X className="size-4" aria-hidden />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {addable.length > 0 && (
            <select
              aria-label="افزودن همکار"
              value=""
              disabled={busy}
              onChange={(e) => {
                const who = addable.find((c) => c.userId === e.target.value);
                if (who) setMember(who.userId, 'member', `${who.name} به گروه افزوده شد`);
              }}
              className="min-h-11 w-full cursor-pointer rounded-full border border-dashed border-[var(--border-control)] bg-transparent px-3.5 text-[13px] text-[var(--text-secondary)]"
            >
              <option value="">افزودن همکار…</option>
              {addable.map((c) => (
                <option key={c.userId} value={c.userId}>{`${c.name}، ${roleLabelFa(c.role)}`}</option>
              ))}
            </select>
          )}
          {cardProblem && <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">{cardProblem}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-hairline)] pt-3">
          {manage && (
            <button type="button" onClick={() => openEdit(space)} className={QUIET_BUTTON}>تغییر نام و توضیح</button>
          )}
          {open && space.my.role && (
            <ConfirmAction
              question="از این گروه بیرون می‌روید؟"
              confirmLabel="بله، بیرون می‌روم"
              onConfirm={() => change(() => mutateApiJson({ url: `${path}/members/${myUserId}`, method: 'DELETE', token }), 'از گروه بیرون رفتید').then(() => setPhoneOpen(false))}
              className={QUIET_BUTTON}
            >
              بیرون رفتن از گروه
            </ConfirmAction>
          )}
          {manage && (
            <ConfirmAction
              question="گروه بسته شود؟ اعضا همچنان آن را می‌بینند، ولی چیز تازه‌ای در آن ثبت نمی‌شود."
              confirmLabel="بله، بسته شود"
              onConfirm={() => change(() => mutateApiJson({ url: `${path}/archive`, method: 'POST', token, body: {} }), `گروه «${space.name}» بسته شد`).then(() => setChosenId(space.id))}
              className={QUIET_BUTTON}
            >
              بستن گروه
            </ConfirmAction>
          )}
          {!open && space.my.mayManage && (
            <button
              type="button"
              disabled={busy}
              onClick={() => quietly(change(() => mutateApiJson({ url: `${path}/restore`, method: 'POST', token, body: {} }), `گروه «${space.name}» دوباره باز شد`))}
              className={QUIET_BUTTON}
            >
              باز کردن گروه
            </button>
          )}
        </div>
      </div>
    );
  };

  /** The open group has two sides for whoever reads it: what is said in it, and its people. It opens on the first. */
  const sideNow = (space: Space): 'talk' | 'people' =>
    space.my.mayRead && !(sideOf.id === space.id && sideOf.side === 'people') ? 'talk' : 'people';
  const sideTabs = (space: Space) => {
    if (!space.my.mayRead) return null;
    const side = sideNow(space);
    return (
      <div role="tablist" aria-label="بخش‌های گروه" className="inline-flex shrink-0 rounded-full bg-[var(--bg-surface-muted)] p-0.5">
        {(
          [
            ['talk', 'گفت‌وگو'],
            ['people', 'اعضا'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={side === key}
            onClick={() => setSideOf({ id: space.id, side: key })}
            className={`min-h-11 cursor-pointer rounded-full px-4 text-[13px] font-medium sm:min-h-9 ${
              side === key ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm' : 'text-[var(--text-secondary)]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    );
  };
  const sideBody = (space: Space, logClassName: string) =>
    sideNow(space) === 'talk' ? (
      <GroupConversation
        key={space.id}
        token={token}
        conversationId={conversationIdOfSpace(space.id)}
        myUserId={myUserId}
        people={space.members.filter((m) => m.active)}
        talk={talkNow}
        onRead={() => void loadNews()}
        readOnlyWhy={whyOnlyRead(space)}
        logClassName={logClassName}
        goTo={goToIn(conversationIdOfSpace(space.id))}
        mayMoveOthers={space.my.mayManage}
        onGoElsewhere={follow}
      />
    ) : (
      cardBody(space)
    );

  const directBody = (row: DirectRow, logClassName: string) => (
    <GroupConversation
      key={row.id}
      token={token}
      conversationId={row.id}
      myUserId={myUserId}
      people={row.working}
      talk={talkNow}
      onRead={() => void loadNews()}
      logClassName={logClassName}
      words={DIRECT_TALK_WORDS}
      goTo={goToIn(row.id)}
      onGoElsewhere={follow}
    />
  );

  const recordBody = (row: RecordRow, logClassName: string) => (
    <RecordTalkBody
      key={row.id}
      token={token}
      myUserId={myUserId}
      type={row.record.type}
      id={row.record.id}
      talk={talkNow}
      onRead={() => void loadNews()}
      logClassName={logClassName}
      goTo={goToIn(row.id)}
      onGoElsewhere={follow}
    />
  );

  const suggest = (s: SpaceSuggestion) => (
    <li key={s.key} className="flex min-h-14 items-center gap-3 rounded-2xl px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-[14px] font-semibold">{s.name}</div>
        <div className="truncate text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{s.why}</div>
      </div>
      <button type="button" aria-label={`ساخت گروه ${s.name}`} disabled={busy} onClick={() => void make(draftFromSuggestion(s), setProblem)} className={QUIET_BUTTON}>
        ساخت
      </button>
    </li>
  );

  const linkType = SPACE_KIND_LINK[draft.kind];
  const placeChoices = linkType ? setup.places.filter((p) => p.type === linkType) : [];
  const others = setup.colleagues.filter((c) => c.userId !== myUserId);

  return (
    <section aria-label="گروه‌ها" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-bold">گروه‌ها</h2>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" aria-label="جست‌وجو در گفت‌وگوها" onClick={() => setSearchOpen(true)} className={`${QUIET_BUTTON} inline-flex items-center gap-1.5`}>
            <Search className="size-4" aria-hidden />
            <span>جست‌وجو</span>
          </button>
          <button type="button" onClick={() => setBookmarksOpen(true)} className={`${QUIET_BUTTON} inline-flex items-center gap-1.5`}>
            <Bookmark className="size-4" aria-hidden />
            <span>نشانک‌های من</span>
          </button>
          <button type="button" onClick={() => openNew()} className={`${MAIN_BUTTON} inline-flex items-center gap-1.5`}>
            <Plus className="size-4" aria-hidden />
            <span>گروه تازه</span>
          </button>
        </div>
      </div>

      <MyBookmarksSheet
        open={bookmarksOpen}
        onClose={() => setBookmarksOpen(false)}
        token={token}
        myUserId={myUserId}
        groupName={(spaceId) => (spaces ?? []).find((s) => s.id === spaceId)?.name ?? null}
        onOpenTalk={openKept}
        onLetGo={() => setLetGo((n) => n + 1)}
      />
      <TalkSearchSheet
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        token={token}
        myUserId={myUserId}
        groupName={(spaceId) => (spaces ?? []).find((s) => s.id === spaceId)?.name ?? null}
        here={searchHere}
        onOpenTalk={openKept}
      />

      {problem && (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-[var(--bg-surface-muted)] px-4 py-3 text-[13px] text-[var(--status-danger)]">
          <span>{problem}</span>
          <button type="button" onClick={() => void load()} className={QUIET_BUTTON}>تلاش دوباره</button>
        </div>
      )}

      {total + talks.length > 5 && (
        <label className="relative block">
          <Search className="pointer-events-none absolute start-3.5 top-1/2 size-4 -translate-y-1/2 text-[var(--text-tertiary)]" aria-hidden />
          <input
            type="search"
            aria-label="جست‌وجو در گروه‌ها و گفت‌وگوها"
            placeholder="نام گروه، همکار، مشتری یا کالا"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            className="min-h-11 w-full rounded-full border border-[var(--border-control)] bg-[var(--bg-surface)] ps-10 pe-4 text-[14px] outline-none focus:border-[var(--brand-primary)]"
          />
        </label>
      )}

      <div className={wide && (chosen || aside) ? 'grid grid-cols-[minmax(240px,320px)_minmax(0,1fr)] items-start gap-4' : ''}>
        <div className="space-y-3">
          <div className="soft-card space-y-0.5 p-2">
            {spaces !== null && total === 0 && !problem && (
              <div className="space-y-1 p-8 text-center text-[14px] text-[var(--text-secondary)]">
                <p>هنوز در هیچ گروهی نیستید.</p>
                <p className="text-[13px]">گروه برای هماهنگی چند همکار روی یک کار است.</p>
              </div>
            )}
            {total > 0 && view.open.length === 0 && view.closed.length === 0 && (
              <p className="p-8 text-center text-[14px] text-[var(--text-secondary)]">گروهی با این نشانه پیدا نشد.</p>
            )}
            {view.open.length > 0 && <ul aria-label="گروه‌های باز" className="space-y-0.5">{view.open.map(row)}</ul>}
            {view.closed.length > 0 && (
              <div className="pt-1">
                <button
                  type="button"
                  aria-expanded={closedShown}
                  onClick={() => setShowClosed(!closedShown)}
                  className="min-h-11 cursor-pointer rounded-full px-3 text-[13px] font-medium text-[var(--text-secondary)] tabular-nums"
                >
                  {`گروه‌های بسته (${formatNumberFa(view.closed.length)})`}
                </button>
                {closedShown && <ul aria-label="گروه‌های بسته" className="space-y-0.5">{view.closed.map(row)}</ul>}
              </div>
            )}
          </div>

          {/* Offered on the page only to start with; afterwards they wait on the new-group sheet. */}
          {spaces !== null && total === 0 && setup.suggestions.length > 0 && (
            <section aria-label="پیشنهادها" className="soft-card space-y-1 p-2">
              <h3 className="px-3 pt-2 text-[13px] font-semibold text-[var(--text-secondary)]">پیشنهاد از روی همکاران و انبارهای شما</h3>
              <ul className="space-y-0.5">{setup.suggestions.map(suggest)}</ul>
            </section>
          )}

          {spaces !== null && (others.length > 0 || allDirects.length > 0) && !(typed.trim() !== '' && shownDirects.length === 0) && (
            <DirectTalkList
              rows={shownDirects}
              chosenId={wide ? (chosenDirect?.id ?? null) : null}
              mayStart={others.length > 0}
              onPick={pickDirect}
              onStart={() => setDirectSheet(true)}
            />
          )}

          {/* Shown once somebody has written about a record this person follows; it starts on the record's own screen. */}
          {allRecords.length > 0 && !(typed.trim() !== '' && shownRecords.length === 0) && (
            <RecordTalkList rows={shownRecords} chosenId={wide ? (chosenRecord?.id ?? null) : null} onPick={pickRecord} />
          )}
        </div>

        {wide && chosenRecord && (
          <section aria-label={`گفت‌وگو دربارهٔ ${chosenRecord.title}`} className="soft-card space-y-3 p-4">
            <div className="min-w-0">
              <h3 title={chosenRecord.title} className="truncate text-[16px] font-bold">{chosenRecord.title}</h3>
              <p className="text-[12px] leading-5 text-[var(--text-secondary)]">{chosenRecord.about}</p>
            </div>
            {recordBody(chosenRecord, 'max-h-[max(220px,calc(100dvh-29rem))] min-h-[180px]')}
          </section>
        )}

        {wide && chosenDirect && (
          <section aria-label={`گفت‌وگو با ${chosenDirect.title}`} className="soft-card space-y-3 p-4">
            <div className="min-w-0">
              <h3 title={chosenDirect.title} className="truncate text-[16px] font-bold">{chosenDirect.title}</h3>
              <p className="text-[12px] leading-5 text-[var(--text-secondary)] tabular-nums">{chosenDirect.about}</p>
            </div>
            {directBody(chosenDirect, 'max-h-[max(220px,calc(100dvh-26rem))] min-h-[180px]')}
          </section>
        )}

        {wide && !aside && chosen && (
          <section aria-label={`گروه ${chosen.name}`} className="soft-card space-y-3 p-4">
            <div className="flex items-center justify-between gap-3">
              <h3 className="min-w-0 truncate text-[16px] font-bold">{chosen.name}</h3>
              {sideTabs(chosen)}
            </div>
            {/* As tall as leaves the box for writing above the bar at the foot of the screen. */}
            {sideBody(chosen, 'max-h-[max(220px,calc(100dvh-26rem))] min-h-[180px]')}
          </section>
        )}
      </div>

      {!wide && chosenDirect && (
        <GlassSheet open={phoneDirectOpen} title={chosenDirect.title} subtitle={chosenDirect.about} onClose={() => setPhoneDirectOpen(false)}>
          {phoneDirectOpen && directBody(chosenDirect, 'max-h-[46dvh] min-h-[160px]')}
        </GlassSheet>
      )}
      {!wide && chosenRecord && (
        <GlassSheet open={phoneRecordOpen} title={chosenRecord.title} subtitle={chosenRecord.about} onClose={() => setPhoneRecordOpen(false)}>
          {phoneRecordOpen && recordBody(chosenRecord, 'max-h-[46dvh] min-h-[160px]')}
        </GlassSheet>
      )}
      <NewDirectSheet open={directSheet} colleagues={others} onClose={() => setDirectSheet(false)} onStart={startDirect} />

      {!wide && chosen && (
        <GlassSheet open={phoneOpen} title={chosen.name} onClose={() => setPhoneOpen(false)}>
          {phoneOpen && (
            <div className="space-y-3">
              {sideTabs(chosen)}
              {sideBody(chosen, 'max-h-[46dvh] min-h-[160px]')}
            </div>
          )}
        </GlassSheet>
      )}

      <GlassSheet
        open={sheet === 'new'}
        title="گروه تازه"
        onClose={() => setSheet(null)}
        footer={
          <button type="button" disabled={busy} onClick={() => void make(draft, setSheetProblem)} className={`${MAIN_BUTTON} w-full`}>
            ساخت گروه
          </button>
        }
      >
        <div className="space-y-4 text-[13px]">
          {setup.suggestions.length > 0 && (
            <div role="group" aria-label="پیشنهادها" className="space-y-1.5">
              <div className="text-[var(--text-secondary)]">پیشنهاد از روی همکاران و انبارهای شما</div>
              <div className="flex flex-wrap gap-1.5">
                {setup.suggestions.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    title={s.why}
                    aria-pressed={draft.originKey === s.key}
                    onClick={() => {
                      setDraft(draftFromSuggestion(s));
                      setSheetProblem(null);
                    }}
                    className={`min-h-11 cursor-pointer rounded-full border border-dashed px-4 text-[13px] font-medium ${
                      draft.originKey === s.key ? 'border-[var(--brand-primary)] text-[var(--brand-primary)]' : 'border-[var(--border-control)] text-[var(--text-primary)]'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          <label className="block space-y-1.5">
            <span className="text-[var(--text-secondary)]">نام گروه</span>
            <input type="text" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="مثلاً نمایشگاه پاییز" className={FIELD} />
          </label>

          <div className="space-y-1.5">
            <div role="radiogroup" aria-label="نوع گروه" className="flex flex-wrap gap-1.5">
              {setup.kinds.map((kind) => (
                <button
                  key={kind}
                  type="button"
                  role="radio"
                  aria-checked={draft.kind === kind}
                  onClick={() => setDraft({ ...draft, kind })}
                  className={`min-h-11 cursor-pointer rounded-full border px-4 text-[13px] font-medium ${
                    draft.kind === kind
                      ? 'border-[var(--brand-primary)] bg-[var(--brand-primary)] text-white'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                  }`}
                >
                  {SPACE_KIND_FA[kind]}
                </button>
              ))}
            </div>
            <p className="text-[12px] leading-5 text-[var(--text-secondary)]">{KIND_HINT[draft.kind]}</p>
          </div>

          {linkType && placeChoices.length > 0 && (
            <label className="block space-y-1.5">
              <span className="text-[var(--text-secondary)]">{PLACE_QUESTION[linkType]}</span>
              <select
                value={draft.placeId}
                onChange={(e) => {
                  const before = placeChoices.find((p) => p.id === draft.placeId)?.name ?? '';
                  const now = placeChoices.find((p) => p.id === e.target.value)?.name ?? '';
                  // The place names the group until somebody types a name of their own.
                  const named = draft.name.trim() === '' || draft.name.trim() === before;
                  setDraft({ ...draft, placeId: e.target.value, name: named && now ? now : draft.name });
                }}
                className={`${FIELD} cursor-pointer`}
              >
                <option value="">انتخاب کنید</option>
                {placeChoices.map((p) => (
                  <option key={p.id} value={p.id} disabled={p.taken}>{p.taken ? `${p.name} (گروه دارد)` : p.name}</option>
                ))}
              </select>
            </label>
          )}

          {others.length > 0 && (
            <div role="group" aria-label="چه کسانی در گروه باشند؟" className="space-y-1.5">
              <div className="text-[var(--text-secondary)]">چه کسانی در گروه باشند؟</div>
              <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-2xl border border-[var(--border-hairline)] p-1">
                {others.map((c) => {
                  const inGroup = draft.memberUserIds.includes(c.userId);
                  return (
                    <label key={c.userId} className="flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-2.5 hover:bg-[var(--bg-surface-muted)]">
                      <input
                        type="checkbox"
                        aria-label={`${c.name}، ${roleLabelFa(c.role)}`}
                        checked={inGroup}
                        onChange={() =>
                          setDraft({ ...draft, memberUserIds: inGroup ? draft.memberUserIds.filter((id) => id !== c.userId) : [...draft.memberUserIds, c.userId] })
                        }
                        className="size-4 accent-[var(--brand-primary)]"
                      />
                      <span className="min-w-0 flex-1 truncate text-[14px]">{c.name}</span>
                      <span className="shrink-0 text-[12px] text-[var(--text-secondary)]">{roleLabelFa(c.role)}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          <label className="block space-y-1.5">
            <span className="text-[var(--text-secondary)]">این گروه برای چیست؟ (اختیاری)</span>
            <input type="text" value={draft.purpose} onChange={(e) => setDraft({ ...draft, purpose: e.target.value })} className={FIELD} />
          </label>
          {sheetProblem && <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">{sheetProblem}</p>}
        </div>
      </GlassSheet>

      <GlassSheet
        open={sheet === 'edit'}
        title="تغییر گروه"
        onClose={() => setSheet(null)}
        footer={
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!chosen) return;
              if (draft.name.trim().length < 2) return setSheetProblem('نام گروه دست‌کم دو حرف می‌خواهد.');
              setSheetProblem(null);
              void change(
                () => mutateApiJson({ url: `/api/spaces/${chosen.id}`, method: 'PATCH', token, body: { name: draft.name.trim().replace(/\s+/g, ' '), purpose: draft.purpose.trim() } }),
                'گروه به‌روز شد'
              ).then(
                () => setSheet(null),
                (err: unknown) => setSheetProblem(said(err))
              );
            }}
            className={`${MAIN_BUTTON} w-full`}
          >
            ذخیره
          </button>
        }
      >
        <div className="space-y-4 text-[13px]">
          <label className="block space-y-1.5">
            <span className="text-[var(--text-secondary)]">نام گروه</span>
            <input type="text" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} className={FIELD} />
          </label>
          <label className="block space-y-1.5">
            <span className="text-[var(--text-secondary)]">این گروه برای چیست؟ (اختیاری)</span>
            <input type="text" value={draft.purpose} onChange={(e) => setDraft({ ...draft, purpose: e.target.value })} className={FIELD} />
          </label>
          {sheetProblem && <p role="alert" className="text-[13px] leading-6 text-[var(--status-danger)]">{sheetProblem}</p>}
        </div>
      </GlassSheet>
    </section>
  );
}
