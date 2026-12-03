/**
 * "Surprise me" limits per visitor (D-104). Spinning again and again is the
 * point, so these are far looser than the contact form's: by default no more
 * than 3 surprises in 5 seconds, 60 in 2 minutes and 300 in 10 minutes, each
 * counted over a sliding window. Only surprises that went through count; a
 * refused one doesn't add to the visitor's count.
 *
 * The counting lives in a small Durable Object per visitor
 * (apps/public/src/lib/shuffle-limiter.ts) that keeps these times in memory
 * only. Nothing is ever written to storage, so nothing about the visitor is
 * kept: once they stop, the object is dropped and its times with it.
 *
 * Whoever is limited is never told the numbers (D-103): they get the same
 * "try again later" as every other limit.
 */

export interface WindowLimit {
  /** How many surprises are allowed within the window. */
  readonly count: number;
  /** The window, in milliseconds. */
  readonly ms: number;
}

export const SHUFFLE_LIMITS: readonly WindowLimit[] = [
  { count: 3, ms: 5_000 },
  { count: 60, ms: 120_000 },
  { count: 300, ms: 600_000 },
];

/**
 * Decides one surprise. `times` is the visitor's earlier accepted surprises,
 * oldest first; returns whether this one may go ahead and the times to keep
 * (older than the longest window are dropped; this one is added if allowed).
 */
export function admitShuffle(
  times: readonly number[],
  now: number,
  limits: readonly WindowLimit[] = SHUFFLE_LIMITS,
): { ok: boolean; times: number[] } {
  const longest = Math.max(0, ...limits.map((l) => l.ms));
  const kept = times.filter((t) => t > now - longest && t <= now);
  const ok = limits.every((l) => kept.filter((t) => t > now - l.ms).length < l.count);
  if (ok) kept.push(now);
  return { ok, times: kept };
}
