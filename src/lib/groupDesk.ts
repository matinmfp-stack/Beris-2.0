import { createPersianMatcher, formatNumberFa } from '../engine/persian.ts';
import {
  SPACE_KIND_FA,
  SPACE_KIND_LINK,
  SPACE_ROLE_FA,
  type Space,
  type SpaceColleague,
  type SpaceKind,
  type SpaceLinkType,
  type SpaceSetup,
  type SpaceSuggestion,
} from '../types/spaces.ts';

/** One group in the list: what kind it is and how many people, and the reader's own place in it. */
export interface GroupRow {
  space: Space;
  about: string;
  mine: string;
}

export const myPlaceWords = (space: Space): string => (space.my.role ? SPACE_ROLE_FA[space.my.role] : 'عضو نیستید');

/**
 * The groups a person sees, cut down by a word: open ones first (their own before the ones they only arrange),
 * closed ones apart. A word finds a group by its name, what it is for, or somebody in it.
 */
export function groupRows(spaces: readonly Space[], typed: string): { open: GroupRow[]; closed: GroupRow[] } {
  const word = typed.trim();
  const matches = word ? createPersianMatcher(word) : () => true;
  const rows = spaces
    .filter((s) => matches([s.name, s.purpose, s.linked?.name ?? '', ...s.members.map((m) => m.name)].join(' ')))
    .map((space) => ({
      space,
      about: `${SPACE_KIND_FA[space.kind]}، ${formatNumberFa(space.members.length)} نفر`,
      mine: myPlaceWords(space),
    }))
    .sort((a, b) => Number(b.space.my.mayRead) - Number(a.space.my.mayRead) || a.space.name.localeCompare(b.space.name, 'fa'));
  return { open: rows.filter((r) => r.space.archivedAtIso === null), closed: rows.filter((r) => r.space.archivedAtIso !== null) };
}

/** What is typed on the "new group" sheet before anything is made. */
export interface GroupDraft {
  name: string;
  kind: SpaceKind;
  purpose: string;
  memberUserIds: string[];
  /** The warehouse, branch or unit this group is for; only read for a kind that has one. */
  placeId: string;
  /** The suggestion this draft started from. */
  originKey?: string;
}

export const GROUP_DRAFT_START: GroupDraft = { name: '', kind: 'project', purpose: '', memberUserIds: [], placeId: '' };

const tidy = (text: string): string => text.trim().replace(/\s+/g, ' ');
const placeOf = (draft: GroupDraft): { type: SpaceLinkType; id: string } | null => {
  const type = SPACE_KIND_LINK[draft.kind];
  return type && draft.placeId ? { type, id: draft.placeId } : null;
};

/** Why this draft cannot be made yet, in the words shown on the sheet; null when it can. */
export function newGroupProblem(draft: GroupDraft, setup: Pick<SpaceSetup, 'kinds' | 'places'>): string | null {
  const name = tidy(draft.name);
  if (name === '') return 'نام گروه را بنویسید.';
  if (name.length < 2) return 'نام گروه دست‌کم دو حرف می‌خواهد.';
  if (!setup.kinds.includes(draft.kind)) return 'این نوع گروه را مدیر کسب‌وکار می‌سازد.';
  const place = placeOf(draft);
  const taken = place && setup.places.find((p) => p.type === place.type && p.id === place.id && p.taken);
  if (taken) return `برای «${taken.name}» از پیش گروهی هست.`;
  return null;
}

/** What is sent to make the group. */
export function newGroupBody(draft: GroupDraft): Record<string, unknown> {
  const place = placeOf(draft);
  const purpose = tidy(draft.purpose);
  return {
    name: tidy(draft.name),
    kind: draft.kind,
    ...(purpose ? { purpose } : {}),
    memberUserIds: draft.memberUserIds,
    ...(place ? { linked: place } : {}),
    ...(draft.originKey ? { originKey: draft.originKey } : {}),
  };
}

export const draftFromSuggestion = (s: SpaceSuggestion): GroupDraft => ({
  name: s.name,
  kind: s.kind,
  purpose: '',
  memberUserIds: [...s.memberUserIds],
  placeId: s.linked?.id ?? '',
  originKey: s.key,
});

/** The working colleagues who are not in the group yet. */
export const whoCanBeAdded = (space: Space, colleagues: readonly SpaceColleague[]): SpaceColleague[] =>
  colleagues.filter((c) => !space.members.some((m) => m.userId === c.userId));
