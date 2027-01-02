/**
 * A work group: people who work together on something. Being in one decides who talks to whom.
 * It never decides which invoices, customers or prices a person sees; that stays with their own role.
 */
export const SPACE_KINDS = ['team', 'department', 'branch', 'warehouse', 'project', 'temporary'] as const;
export type SpaceKind = (typeof SPACE_KINDS)[number];

/** The standing groups of a business. Only whoever runs the business makes these. */
export const STANDING_SPACE_KINDS: readonly SpaceKind[] = ['team', 'department', 'branch', 'warehouse'];

export const SPACE_ROLES = ['manager', 'member', 'follower'] as const;
/** A manager arranges the group, a member takes part, a follower only reads. */
export type SpaceRole = (typeof SPACE_ROLES)[number];

export const SPACE_LINK_TYPES = ['warehouse', 'office', 'department'] as const;
export type SpaceLinkType = (typeof SPACE_LINK_TYPES)[number];

/** The one kind of place each standing kind of group is tied to. A team is tied to nothing. */
export const SPACE_KIND_LINK: Partial<Record<SpaceKind, SpaceLinkType>> = { warehouse: 'warehouse', branch: 'office', department: 'department' };

export interface SpaceMember {
  userId: string;
  name: string;
  role: SpaceRole;
  /** False once the person's account is turned off; they stay in the list so the others know. */
  active: boolean;
}

/** What the person asking may do in one group. */
export interface SpaceRights {
  role: SpaceRole | null;
  /** Read what is said and shared in the group. Only for people in it. */
  mayRead: boolean;
  mayPost: boolean;
  /** Rename, close, and change who is in it. A manager of the group, or whoever runs the business. */
  mayManage: boolean;
}

export interface Space {
  id: string;
  name: string;
  kind: SpaceKind;
  purpose: string;
  linked?: { type: SpaceLinkType; id: string; name: string };
  archivedAtIso: string | null;
  createdByUserId: string | null;
  members: SpaceMember[];
  my: SpaceRights;
}

export const SPACE_ROLE_FA: Record<SpaceRole, string> = {
  manager: 'مدیر گروه',
  member: 'عضو',
  follower: 'دنبال‌کننده',
};

export const SPACE_KIND_FA: Record<SpaceKind, string> = {
  team: 'تیم',
  department: 'واحد',
  branch: 'شعبه',
  warehouse: 'انبار',
  project: 'پروژه',
  temporary: 'موقت',
};

/** A working colleague, as far as putting them in a group needs: who they are and their job. */
export interface SpaceColleague {
  userId: string;
  name: string;
  role: string;
}

export interface SpacePlace {
  type: SpaceLinkType;
  id: string;
  name: string;
  /** A live group is already tied to it. */
  taken: boolean;
}

/** A group the shape of the business calls for and that is not there yet. Nothing is made until somebody asks. */
export interface SpaceSuggestion {
  /** Stays the same for the same suggestion, so one that was made or closed is not offered again. */
  key: string;
  name: string;
  kind: SpaceKind;
  linked?: { type: SpaceLinkType; id: string };
  memberUserIds: string[];
  why: string;
}

/** What the "new group" screen needs before anything is made. */
export interface SpaceSetup {
  colleagues: SpaceColleague[];
  /** The kinds this person may make. */
  kinds: SpaceKind[];
  places: SpacePlace[];
  suggestions: SpaceSuggestion[];
}
