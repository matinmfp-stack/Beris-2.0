import { createClientIdempotencyKey } from './offline.ts';

const KEEP_MS = 15 * 60_000;

/**
 * Keys for requests whose answer was lost. The server may have recorded such a request, so sending the very
 * same one again has to carry the same key; the server then gives back the first answer instead of a second document.
 */
export function createRetryKeys(now: () => number = Date.now) {
  const unanswered = new Map<string, { key: string; at: number }>();
  return {
    keyFor(signature: string): string {
      const kept = unanswered.get(signature);
      return kept && now() - kept.at < KEEP_MS ? kept.key : createClientIdempotencyKey();
    },
    answered(signature: string): void {
      unanswered.delete(signature);
    },
    lost(signature: string, key: string): void {
      unanswered.set(signature, { key, at: now() });
    },
  };
}

/** True when the error does not say whether the server did the work: no answer at all, or a server-side failure. */
export function isAnswerLost(err: unknown): boolean {
  if (err instanceof Error && err.name === 'ConflictHttpError') return false;
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status !== 'number' || status >= 500 || status === 408;
}
