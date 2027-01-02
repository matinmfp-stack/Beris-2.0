import { normalizePersianTight } from '../engine/persian.ts';

/**
 * The form a message and a search are both brought to before they are compared: one way of writing
 * each letter and digit, small Latin letters, and no spaces or half-spaces at all, so the same words
 * are found however they were typed.
 *
 * The server stores this key beside every message. If what this gives for the same text ever
 * changes, the stored keys have to be made again by a migration.
 */
export const searchKey = (text: string): string => normalizePersianTight(text);

/** The piece of a text that a search found, as it was written, with some of what stands around it. */
export interface FoundPiece {
  before: string;
  match: string;
  after: string;
}

const onOneLine = (text: string): string => text.replace(/\s+/g, ' ');

/**
 * Where the words of a search stand in a text: the piece as it was written, however the search was
 * typed, with up to `room` letters on each side, cut between words. Nothing when the words are not
 * there. It only decides what is shown darker on screen; what is found was the server's answer.
 */
export function foundIn(text: string, query: string, room: { before: number; after: number } = { before: 40, after: 120 }): FoundPiece | null {
  const wanted = searchKey(query);
  if (!wanted) return null;
  // The key of the text, and for each letter of the key the place in the text it came from.
  let key = '';
  const from: number[] = [];
  let place = 0;
  for (const letter of text) {
    const part = searchKey(letter);
    for (let i = 0; i < part.length; i += 1) from.push(place);
    key += part;
    place += letter.length;
  }
  // Some letters are written another way beside their neighbours: then no piece is marked, rather than a wrong one.
  if (key !== searchKey(text)) return null;
  const at = key.indexOf(wanted);
  if (at < 0) return null;
  const start = from[at];
  const lastLetter = from[at + wanted.length - 1];
  const end = lastLetter + (text.codePointAt(lastLetter)! > 0xffff ? 2 : 1);

  let before = text.slice(0, start);
  if (before.length > room.before) {
    const kept = before.slice(-room.before);
    const gap = kept.search(/\s/);
    before = `…${gap >= 0 && gap < kept.length - 1 ? kept.slice(gap + 1) : kept}`;
  }
  let after = text.slice(end);
  if (after.length > room.after) {
    const kept = after.slice(0, room.after);
    const gap = kept.search(/\s\S*$/);
    after = `${gap > 0 ? kept.slice(0, gap) : kept}…`;
  }
  return { before: onOneLine(before), match: text.slice(start, end), after: onOneLine(after) };
}
