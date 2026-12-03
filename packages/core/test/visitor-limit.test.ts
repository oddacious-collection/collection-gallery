import { describe, expect, it } from 'vitest';
import {
  type ActionState,
  type Tier,
  VISITOR_LIMITS,
  decide,
  emptyState,
  forgetAt,
  nextAllowedAt,
  worthKeeping,
} from '../src/visitor-limit.ts';

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;

/** Runs tries at the given times (ms); returns each answer and the final state. */
function run(at: number[], tiers: readonly Tier[], start: ActionState = emptyState()) {
  let state = start;
  const ok: boolean[] = [];
  const records: Array<{ at: number; tier: number; until: number }> = [];
  for (const now of at) {
    const d = decide(state, now, tiers);
    state = d.state;
    ok.push(d.ok);
    if (d.record) records.push({ at: now, ...d.record });
  }
  return { ok, state, records };
}

describe('escalating limits per visitor (D-105)', () => {
  it("are the owner's numbers", () => {
    expect(VISITOR_LIMITS.shuffle).toEqual([
      { count: 3, windowMs: 5 * S, blockMs: 15 * S },
      { count: 40, windowMs: 2 * MIN, blockMs: 10 * MIN },
      { count: 600, windowMs: HOUR, blockMs: 24 * HOUR },
    ]);
    expect(VISITOR_LIMITS.search).toEqual([
      { count: 10, windowMs: 10 * S, blockMs: 30 * S },
      { count: 60, windowMs: 5 * MIN, blockMs: 15 * MIN },
      { count: 300, windowMs: HOUR, blockMs: 24 * HOUR },
    ]);
    expect(VISITOR_LIMITS.like).toEqual([
      { count: 10, windowMs: 10 * S, blockMs: MIN },
      { count: 60, windowMs: 10 * MIN, blockMs: HOUR },
      { count: 200, windowMs: HOUR, blockMs: 24 * HOUR },
    ]);
  });

  it('follow the principle: each tier blocks longer and lets through less than the one below', () => {
    for (const tiers of Object.values(VISITOR_LIMITS)) {
      for (let i = 1; i < tiers.length; i++) {
        const lower = tiers[i - 1] as Tier;
        const upper = tiers[i] as Tier;
        expect(upper.blockMs).toBeGreaterThan(lower.blockMs);
        // What the lower tier lets through over the upper tier's window.
        const lowerLets = (lower.count * upper.windowMs) / lower.windowMs;
        expect(upper.count).toBeLessThan(lowerLets);
      }
    }
  });

  const shuffle = VISITOR_LIMITS.shuffle;

  it('allows 3 quick surprises, blocks the 4th for 15 s', () => {
    const { ok, state, records } = run([0, 100, 200, 300], shuffle);
    expect(ok).toEqual([true, true, true, false]);
    expect(state.until).toBe(300 + 15 * S);
    expect(records).toEqual([{ at: 300, tier: 1, until: 15_300 }]);
    // Still blocked just before it ends; free once it has, if they waited.
    expect(decide(state, 15_299, shuffle).ok).toBe(false);
    expect(run([0, 100, 200, 300, 15_301], shuffle).ok.at(-1)).toBe(true);
  });

  it('tries made while blocked count: hammering through a block escalates to 10 minutes', () => {
    // 4 a second for 2 minutes: blocked at once, and the 41st try in 2
    // minutes raises the block to tier 2.
    const at = Array.from({ length: 480 }, (_, i) => i * 250);
    const { ok, state, records } = run(at, shuffle);
    expect(ok.slice(0, 3).every(Boolean)).toBe(true);
    expect(ok.slice(3).some(Boolean)).toBe(false);
    expect(state.tier).toBe(2);
    expect(records.map((r) => r.tier)).toEqual([1, 2]);
    const raised = records[1];
    expect(raised?.until).toBe((raised?.at ?? 0) + 10 * MIN);
  });

  it('a lower tier never shortens or replaces a higher block', () => {
    const blocked: ActionState = { times: [], until: 10 * MIN, tier: 2, recordedTier1At: null };
    const { ok, state, records } = run([0, 1, 2, 3, 4], shuffle, blocked);
    expect(ok.every((x) => !x)).toBe(true);
    expect(state.until).toBe(10 * MIN);
    expect(state.tier).toBe(2);
    expect(records).toEqual([]);
  });

  it('after a block ends, the tries made during it still count', () => {
    // Blocked at 0.3 s for 15 s; kept trying every second; at 16 s the last
    // 5 seconds hold 5 tries, so the very next try is blocked again.
    const at = [0, 100, 200, 300, ...Array.from({ length: 16 }, (_, i) => 1_000 + i * 1_000)];
    const { ok } = run(at, shuffle);
    expect(ok.at(-1)).toBe(false);
  });

  it('records a lowest-tier block at most once a minute', () => {
    // Bursts of 4 every 20 s for 2 minutes: blocked each burst, recorded
    // once a minute.
    const at = Array.from({ length: 6 }, (_, b) => [0, 1, 2, 3].map((i) => 20 * S * b + i)).flat();
    const { ok, records } = run(at, shuffle);
    expect(ok.filter((x) => !x).length).toBe(6);
    expect(records.map((r) => r.at)).toEqual([3, 60 * S + 3]);
  });

  it('the hour tier: 600 surprises in an hour blocks for a day', () => {
    // One every 5.9 s stays under tiers 1 and 2; the 601st in an hour is
    // blocked for a day.
    const at = Array.from({ length: 601 }, (_, i) => i * 5_900);
    const { ok, state } = run(at, shuffle);
    expect(ok.slice(0, 600).every(Boolean)).toBe(true);
    expect(ok[600]).toBe(false);
    expect(state.tier).toBe(3);
    expect(state.until - (at[600] ?? 0)).toBe(24 * HOUR);
  });

  it('keeps only as many times as the tiers need', () => {
    const at = Array.from({ length: 2_000 }, (_, i) => i);
    const { state } = run(at, shuffle);
    expect(state.times.length).toBe(601);
  });

  it('a light visitor is never written; a heavy or long-blocked one is', () => {
    const light = run([0, 1_000, 2_000], VISITOR_LIMITS.search).state;
    expect(worthKeeping(light, 2_000, VISITOR_LIMITS.search)).toBe(false);
    // Half of tier 2 (30 in 5 minutes).
    const heavy = run(
      Array.from({ length: 30 }, (_, i) => i * 5_000),
      VISITOR_LIMITS.search,
    ).state;
    expect(worthKeeping(heavy, 29 * 5_000, VISITOR_LIMITS.search)).toBe(true);
    // A 15 s block isn't written; a 10-minute one is.
    expect(worthKeeping({ ...emptyState(), until: 15 * S }, 0, shuffle)).toBe(false);
    expect(worthKeeping({ ...emptyState(), until: 10 * MIN }, 0, shuffle)).toBe(true);
  });

  it('is forgotten once its block is over and its tries have aged out', () => {
    expect(forgetAt({ ...emptyState(), times: [1_000], until: 0 }, shuffle)).toBe(1_000 + HOUR);
    expect(forgetAt({ ...emptyState(), times: [1_000], until: 48 * HOUR }, shuffle)).toBe(
      48 * HOUR,
    );
  });

  it('a client pacing itself with nextAllowedAt is never refused', () => {
    for (const tiers of Object.values(VISITOR_LIMITS)) {
      let state = emptyState();
      const mine: number[] = [];
      let now = 0;
      for (let i = 0; i < 800; i++) {
        now = nextAllowedAt(mine, now, tiers);
        const d = decide(state, now, tiers);
        expect(d.ok).toBe(true);
        state = d.state;
        mine.push(now);
      }
    }
  });
});
