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
  linked?: { type: SpaceLinkType; id: string };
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
