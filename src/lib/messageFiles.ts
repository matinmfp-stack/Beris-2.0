import { toPersianDigits } from '../engine/persian.ts';
import { FILE_MAX_BYTES, type MessageFile } from '../types/conversations.ts';

/** Words about the files of a message. Nothing here reaches the server. */
const KB = 1024;
const MB = 1024 * 1024;

/** The size of a file the way a person says it: whole kilobytes, megabytes with one decimal when it tells something. */
export function fileSizeWords(bytes: number): string {
  if (bytes < KB) return `${toPersianDigits(String(Math.max(0, Math.round(bytes))))} بایت`;
  if (bytes < MB) return `${toPersianDigits(String(Math.round(bytes / KB)))} کیلوبایت`;
  const mb = (bytes / MB).toFixed(1).replace(/\.0$/, '');
  return `${toPersianDigits(mb).replace('.', '٫')} مگابایت`;
}

/** Minutes and seconds of a recording. Nothing when its length is not known. */
export function durationWords(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return '';
  const seconds = Math.round(ms / 1000);
  return toPersianDigits(`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`);
}

/** The name a recording travels under: its ending tells the server which kind of sound file to expect. */
export function voiceFileName(mime: string): string {
  if (mime.includes('mp4')) return 'voice.m4a';
  if (mime.includes('ogg')) return 'voice.ogg';
  return 'voice.webm';
}

/** What a message without text carries, in a word or two, for the line that quotes it. */
export function fileWords(files: readonly MessageFile[]): string {
  if (files.length === 0) return '';
  if (files.length > 1) return `${toPersianDigits(String(files.length))} فایل`;
  const [file] = files;
  if (file.kind === 'image') return 'عکس';
  if (file.kind === 'audio') return 'صدا';
  if (file.kind === 'video') return 'فیلم';
  return file.name;
}

/** Said on the spot, before a byte travels. What a file is, is the server's to say. */
export function refusedBeforeSending(file: { size: number }): string | null {
  if (file.size < 1) return 'این فایل خالی است.';
  if (file.size > FILE_MAX_BYTES) return `این فایل از ${toPersianDigits(String(FILE_MAX_BYTES / MB))} مگابایت بزرگ‌تر است.`;
  return null;
}
