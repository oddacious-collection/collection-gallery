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
      { count: 10, windowMs: 10 * S, blockMs: 15 * S },
      { count: 60, windowMs: 2 * MIN, blockMs: 10 * MIN },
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

  it('allows 10 quick surprises, blocks the 11th for 15 s', () => {
    const quick = Array.from({ length: 11 }, (_, i) => i * 100);
    const { ok, state, records } = run(quick, shuffle);
    expect(ok).toEqual([...Array<boolean>(10).fill(true), false]);
    expect(state.until).toBe(1_000 + 15 * S);
    expect(records).toEqual([{ at: 1_000, tier: 1, until: 16_000 }]);
    // Still blocked just before it ends; free once it has, if they waited.
    expect(decide(state, 15_999, shuffle).ok).toBe(false);
    expect(run([...quick, 16_001], shuffle).ok.at(-1)).toBe(true);
  });

  it('tries made while blocked count: hammering through a block escalates to 10 minutes', () => {
    // 4 a second for 2 minutes: blocked after 10, and the 61st try in 2
    // minutes raises the block to tier 2.
    const at = Array.from({ length: 480 }, (_, i) => i * 250);
    const { ok, state, records } = run(at, shuffle);
    expect(ok.slice(0, 10).every(Boolean)).toBe(true);
    expect(ok.slice(10).some(Boolean)).toBe(false);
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
    // Blocked at 1 s for 15 s; kept trying twice a second; when the block
    // ends the last 10 seconds hold 20 tries, so the very next try is
    // blocked again.
    const at = [
      ...Array.from({ length: 11 }, (_, i) => i * 100),
      ...Array.from({ length: 32 }, (_, i) => 1_500 + i * 500),
    ];
    const { ok } = run(at, shuffle);
    expect(ok.at(-1)).toBe(false);
  });

  it('records a lowest-tier block at most once a minute', () => {
    // Bursts of 11 every 20 s (55 in all, under tier 2): blocked each burst,
    // recorded once a minute.
    const burst = Array.from({ length: 11 }, (_, i) => i);
    const at = Array.from({ length: 5 }, (_, b) => burst.map((i) => 20 * S * b + i)).flat();
    const { ok, records } = run(at, shuffle);
    expect(ok.filter((x) => !x).length).toBe(5);
    expect(records.map((r) => r.at)).toEqual([10, 60 * S + 10]);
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
