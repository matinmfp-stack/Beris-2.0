import crypto from 'node:crypto';

/**
 * One mark for each person, which moves when something is said in a conversation they read, or when
 * they themselves have read further (so their other open windows follow).
 *
 * The business has its own mark (changeMark.ts), which makes every open screen load the workspace
 * again. A message is not a change of the business's records, so it does not move that one: it moves
 * a count kept for the conversation, and a person's mark is made from the counts of the conversations
 * they read now. Coming into a group or leaving it changes the list, so it moves the mark too.
 *
 * Kept in memory, like the business mark: a restart begins a new series and every screen asks again.
 */
const series = crypto.randomBytes(6).toString('hex');
const said = new Map<string, number>();
const seen = new Map<string, number>();
const person = (businessId: string, userId: string): string => `${businessId}\n${userId}`;

/** Something was written, changed or taken back in this conversation. */
export function markConversationChanged(conversationId: string): void {
  said.set(conversationId, (said.get(conversationId) ?? 0) + 1);
}

/** This person has read further. */
export function markPersonRead(businessId: string, userId: string): void {
  const key = person(businessId, userId);
  seen.set(key, (seen.get(key) ?? 0) + 1);
}

/** The mark of one person, from the conversations they read now. It tells nothing about what was said. */
export function talkMarkOf(businessId: string, userId: string, conversationIds: string[]): string {
  const counts = [...conversationIds].sort().map((id) => `${id}=${said.get(id) ?? 0}`).join(';');
  const digest = crypto.createHash('sha256').update(`${counts}|${seen.get(person(businessId, userId)) ?? 0}`).digest('hex').slice(0, 16);
  return `${series}.${digest}`;
}
