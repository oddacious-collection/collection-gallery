/**
 * Escalating limits per visitor (D-105), for search, "Surprise me" and likes.
 * Shared by the public Worker (whose VisitorLimiter Durable Object enforces
 * them), the admin (which shows who is limited) and the leak crawler (which
 * paces itself by them).
 *
 * The owner's model: the more you try, the longer the block. Every try
 * counts, including tries made while blocked; each tier blocks for longer
 * than the one below it, and each tier's sustained rate is below what the
 * tier under it lets through. A visitor blocked from one action can still do
 * the others.
 *
 * Whoever is limited is never told the numbers (D-103): every limit answers
 * the same "try again later".
 */

export type LimitAction = 'search' | 'shuffle' | 'like';
export const LIMIT_ACTIONS: readonly LimitAction[] = ['search', 'shuffle', 'like'];

export interface Tier {
  /** More than this many tries within `windowMs` starts a block. */
  readonly count: number;
  readonly windowMs: number;
  /** How long the block lasts. */
  readonly blockMs: number;
}

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Lowest tier first. Surprise me's numbers are the owner's (2026-12-02). */
export const VISITOR_LIMITS: Readonly<Record<LimitAction, readonly Tier[]>> = {
  shuffle: [
    // Owner, 2026-12-03 (D-110): at least 10 quick surprises before a pause.
    { count: 10, windowMs: 10 * S, blockMs: 15 * S },
    { count: 60, windowMs: 2 * MIN, blockMs: 10 * MIN },
    { count: 600, windowMs: HOUR, blockMs: DAY },
  ],
  search: [
    { count: 10, windowMs: 10 * S, blockMs: 30 * S },
    { count: 60, windowMs: 5 * MIN, blockMs: 15 * MIN },
    { count: 300, windowMs: HOUR, blockMs: DAY },
  ],
  like: [
    { count: 10, windowMs: 10 * S, blockMs: MIN },
    { count: 60, windowMs: 10 * MIN, blockMs: HOUR },
    { count: 200, windowMs: HOUR, blockMs: DAY },
  ],
};

/** A block this long or longer is written to storage (it must survive the object leaving memory). */
export const WRITE_BLOCKS_FROM_MS = 10 * MIN;
/** A lowest-tier block is recorded in the security log at most this often per visitor and action. */
export const TIER1_RECORD_EVERY_MS = MIN;

/** One visitor's state for one action. */
export interface ActionState {
  /** Recent tries, oldest first (only as many as the tiers need). */
  times: number[];
  /** Blocked until this time (ms), or 0. */
  until: number;
  /** The tier (1-based) of the current or last block, 0 if none. */
  tier: number;
  /** When a lowest-tier block was last recorded (for TIER1_RECORD_EVERY_MS), or null. */
  recordedTier1At: number | null;
  /**
   * Search only (R-14): searches this visitor ran recently, by key (a
   * SHA-256 of the normalized search, never the words) → when. Kept with
   * the rest of the state: in memory, and written only for heavy visitors.
   */
  recent?: Record<string, number>;
}

export const emptyState = (): ActionState => ({
  times: [],
  until: 0,
  tier: 0,
  recordedTier1At: null,
});

export interface Decision {
  ok: boolean;
  state: ActionState;
  /** Set when this try started (or raised) a block that should be recorded. */
  record?: { tier: number; until: number };
}

/** How long a search this visitor ran is "already remembered" for them (R-14). */
export const RECENT_SEARCH_MS = 5 * MIN;
/** At most this many recent searches per visitor (the oldest go first). */
export const RECENT_SEARCH_MAX = 100;
/**
 * A visitor with this many different searches in RECENT_SEARCH_MS is heavy
 * enough to have them written (like worthKeeping's counts), so an idle
 * object leaving memory doesn't make them count again (the leak crawl runs
 * about 20). People rarely run 10 different searches in 5 minutes.
 */
export const RECENT_SEARCH_KEEP_FROM = 10;
const SEARCH_KEY = /^[0-9a-f]{64}$/;

/** Did this visitor run this search (by key) within RECENT_SEARCH_MS? Then it isn't counted again. */
export function isRecentSearch(s: ActionState | undefined, key: string, now: number): boolean {
  const at = s?.recent?.[key];
  return at !== undefined && at <= now && now - at < RECENT_SEARCH_MS;
}

/** The state with this search noted as run now (old and surplus entries dropped). */
export function noteRecentSearch(s: ActionState, key: string, now: number): ActionState {
  if (!SEARCH_KEY.test(key)) return s;
  const kept = Object.entries(s.recent ?? {})
    .filter(([k, at]) => k !== key && at <= now && now - at < RECENT_SEARCH_MS)
    .sort((a, b) => a[1] - b[1])
    .slice(-(RECENT_SEARCH_MAX - 1));
  return { ...s, recent: Object.fromEntries([...kept, [key, now]]) };
}

/** The most tries any tier needs to see: the largest count, plus this one. */
const keepFor = (tiers: readonly Tier[]) => Math.max(0, ...tiers.map((t) => t.count)) + 1;
const longest = (tiers: readonly Tier[]) => Math.max(0, ...tiers.map((t) => t.windowMs));

/**
 * Decides one try at `now`. Every try is counted, allowed or not. While
 * blocked, only a higher tier can replace the block (and lengthen it); once a
 * block ends, the tries made during it still count, so someone who kept
 * hammering is blocked again at once, and soon at the next tier.
 */
export function decide(prev: ActionState, now: number, tiers: readonly Tier[]): Decision {
  const since = now - longest(tiers);
  const times = prev.times.filter((t) => t > since && t <= now);
  times.push(now);
  if (times.length > keepFor(tiers)) times.splice(0, times.length - keepFor(tiers));

  // The highest tier this try is over, 1-based (0: none).
  let over = 0;
  tiers.forEach((t, i) => {
    const inWindow = times.filter((x) => x > now - t.windowMs).length;
    if (inWindow > t.count) over = i + 1;
  });

  const blocked = prev.until > now;
  const state: ActionState = { ...prev, times };
  if (blocked && over <= prev.tier) return { ok: false, state };
  if (over === 0) return { ok: true, state: { ...state, until: 0, tier: 0 } };

  const tier = tiers[over - 1] as Tier;
  const until = Math.max(now + tier.blockMs, blocked ? prev.until : 0);
  const next: ActionState = { ...state, until, tier: over };
  if (over === 1) {
    const last = prev.recordedTier1At;
    if (last !== null && now - last < TIER1_RECORD_EVERY_MS) return { ok: false, state: next };
    return { ok: false, state: { ...next, recordedTier1At: now }, record: { tier: over, until } };
  }
  return { ok: false, state: next, record: { tier: over, until } };
}

/**
 * Whether this state needs to be in storage: a visitor at half or more of
 * the count of any tier a minute or longer (an idle object leaves memory after about 10 seconds,
 * which would otherwise quietly reset the hour-long counts), or blocked for
 * WRITE_BLOCKS_FROM_MS or more. Light visitors are never written.
 */
export function worthKeeping(s: ActionState, now: number, tiers: readonly Tier[]): boolean {
  if (s.until - now >= WRITE_BLOCKS_FROM_MS) return true;
  return tiers.some(
    (t) => t.windowMs >= MIN && s.times.filter((x) => x > now - t.windowMs).length * 2 >= t.count,
  );
}

/** When everything in this state can be forgotten: its block is over and its tries have aged out. */
export function forgetAt(s: ActionState, tiers: readonly Tier[]): number {
  const last = s.times.at(-1) ?? 0;
  return Math.max(s.until, last + longest(tiers));
}

/**
 * The earliest time a well-behaved client (the leak crawler) may try again
 * without going over any tier, given its own earlier tries.
 */
export function nextAllowedAt(
  times: readonly number[],
  now: number,
  tiers: readonly Tier[],
): number {
  let at = now;
  for (const t of tiers) {
    const inWindow = times.filter((x) => x > at - t.windowMs).sort((a, b) => a - b);
    // Adding one must leave at most `count` in the window.
    if (inWindow.length >= t.count) {
      const oldestToDrop = inWindow[inWindow.length - t.count] as number;
      at = Math.max(at, oldestToDrop + t.windowMs + 1);
    }
  }
  return at;
}

/** The name of a visitor's limiter object (the public Worker's VisitorLimiter; the admin's Lift limit). */
export const limiterName = (visitor: string): string => `v:${visitor}`;

/**
 * What the admin may ask of a visitor's limiter object: forget one action
 * (Lift limit). The public Worker's VisitorLimiter implements it; the admin
 * reaches it through a Durable Object binding to that class, its only path
 * into the public Worker.
 */
export interface VisitorLimiterLift {
  lift(action: LimitAction): Promise<void>;
}

const span = (ms: number): string => {
  if (ms < MIN) return `${ms / S} seconds`;
  if (ms < HOUR) return ms === MIN ? 'a minute' : `${ms / MIN} minutes`;
  if (ms < DAY) return ms === HOUR ? 'an hour' : `${ms / HOUR} hours`;
  return ms === DAY ? 'a day' : `${ms / DAY} days`;
};

/** A tier in plain words, for the owner only (never shown to visitors, D-103): "more than 10 in 10 seconds, blocked for 30 seconds". */
export const tierWords = (t: Tier): string =>
  `more than ${t.count} in ${span(t.windowMs)}, blocked for ${span(t.blockMs)}`;
