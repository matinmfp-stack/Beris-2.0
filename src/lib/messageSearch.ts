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
