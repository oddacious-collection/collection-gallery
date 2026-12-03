/**
 * Shuffle and "Surprise me", M3 step 10 (PUB-09, PUB-10, D-83).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { contextPosition, listContextCards, shufflePick } from '../src/public/catalog.ts';
import { SHUFFLE_CODE, newShuffleCode, shuffleOrder, shuffleSpot } from '../src/public/shuffle.ts';
import { SHUFFLE_LIMITS, admitShuffle } from '../src/public/shuffle-limit.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';

const ids = Array.from({ length: 12 }, (_, i) => `id-${String(i).padStart(2, '0')}`);

describe('the shuffle order', () => {
  it('codes are 8 letters or digits, and differ', () => {
    const a = newShuffleCode();
    expect(a).toMatch(SHUFFLE_CODE);
    expect(new Set(Array.from({ length: 50 }, newShuffleCode)).size).toBe(50);
  });

  it('is a permutation, the same for the same code whatever the input order', () => {
    const order = shuffleOrder(ids, 'abcd1234');
    expect([...order].sort()).toEqual(ids);
    expect(shuffleOrder([...ids].reverse(), 'abcd1234')).toEqual(order);
    expect(shuffleOrder(ids, 'zzzz9999')).not.toEqual(order);
  });

  it('a new cycle is a fresh order that never starts with the last item shown', () => {
    for (const code of ['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'dddddddd', 'eeeeeeee']) {
      for (let cycle = 1; cycle < 20; cycle++) {
        const before = shuffleOrder(ids, code, cycle - 1);
        const now = shuffleOrder(ids, code, cycle);
        expect([...now].sort()).toEqual(ids);
        expect(now[0]).not.toBe(before[before.length - 1]);
      }
    }
    // Two items: the boundary rule still holds.
    for (let cycle = 1; cycle < 10; cycle++) {
      const two = ['x', 'y'];
      expect(shuffleOrder(two, 'ffffffff', cycle)[0]).not.toBe(
        shuffleOrder(two, 'ffffffff', cycle - 1)[1],
      );
    }
  });

  it('maps the nth surprise to a cycle and a place', () => {
    expect(shuffleSpot(1, 5)).toEqual({ cycle: 0, index: 0 });
    expect(shuffleSpot(5, 5)).toEqual({ cycle: 0, index: 4 });
    expect(shuffleSpot(6, 5)).toEqual({ cycle: 1, index: 0 });
    expect(shuffleSpot(0, 5)).toEqual({ cycle: 0, index: 0 });
  });
});

describe('surprises over public items', () => {
  it('no repeats until the scope is shown; only public items; the feed follows', async () => {
    const cat = await createCategory(env.DB, { name: 'Shuffle cat' }, ACTOR);
    const slugs: string[] = [];
    for (let i = 0; i < 4; i++) {
      const it = await createItem(env.DB, { title: `Shuffled ${i}` }, ACTOR);
      await setItemCategories(env.DB, it.id, [cat.id], ACTOR);
      await insertMedia(it.id);
      await setItemStatus(env.DB, it.id, 'public', ACTOR);
      slugs.push(it.slug);
    }
    const hidden = await createItem(env.DB, { title: 'Shuffled hidden' }, ACTOR);
    await setItemCategories(env.DB, hidden.id, [cat.id], ACTOR);
    const scope = { kind: 'category', slug: cat.slug, descendants: true } as const;

    const picks: string[] = [];
    for (let n = 1; n <= 8; n++)
      picks.push((await shufflePick(env.DB, scope, 'qwer5678', n)) ?? '');
    expect(new Set(picks.slice(0, 4))).toEqual(new Set(slugs));
    expect(new Set(picks.slice(4))).toEqual(new Set(slugs));
    expect(picks[4]).not.toBe(picks[3]);
    expect(picks).not.toContain(hidden.slug);
    // Again, and from a "reload": the same picks.
    expect(await shufflePick(env.DB, scope, 'qwer5678', 3)).toBe(picks[2]);
    expect(await shufflePick(env.DB, scope, 'not a code', 1)).toBeNull();

    // The feed in shuffle mode walks the same order; positions match.
    const ctx = { ...scope, shuffle: { code: 'qwer5678', n: 2 } };
    const cards = (await listContextCards(env.DB, ctx, 0, 10)).cards.map((c) => c.slug);
    expect(cards).toEqual(picks.slice(0, 4));
    expect(await contextPosition(env.DB, ctx, picks[2] ?? '')).toBe(2);
    // Surprise 6 is in the second cycle: the feed shows that cycle.
    const later = { ...scope, shuffle: { code: 'qwer5678', n: 6 } };
    expect((await listContextCards(env.DB, later, 0, 10)).cards.map((c) => c.slug)).toEqual(
      picks.slice(4, 8),
    );
  });

  it('an empty scope has no surprise', async () => {
    const empty = await createCategory(env.DB, { name: 'Shuffle empty' }, ACTOR);
    expect(
      await shufflePick(
        env.DB,
        { kind: 'category', slug: empty.slug, descendants: true },
        'qwer5678',
        1,
      ),
    ).toBeNull();
  });
});

describe('Surprise me limits per visitor (D-104)', () => {
  /** Runs surprises at the given times (ms) and returns which went through. */
  const run = (at: number[]) => {
    let times: number[] = [];
    return at.map((now) => {
      const r = admitShuffle(times, now);
      times = r.times;
      return r.ok;
    });
  };

  it("are the owner's numbers: 3 in 5 s, 60 in 2 min, 300 in 10 min", () => {
    expect(SHUFFLE_LIMITS).toEqual([
      { count: 3, ms: 5_000 },
      { count: 60, ms: 120_000 },
      { count: 300, ms: 600_000 },
    ]);
  });

  it('allows 3 quick surprises, refuses the 4th, and another once 5 s have passed', () => {
    expect(run([0, 100, 200, 300, 4_999, 5_000])).toEqual([true, true, true, false, false, true]);
  });

  it("a refused surprise doesn't count", () => {
    // Hammering while limited doesn't push the next allowed surprise back.
    const at = [0, 1, 2, ...Array.from({ length: 50 }, (_, i) => 100 + i * 50), 5_001];
    const ok = run(at);
    expect(ok.slice(0, 3)).toEqual([true, true, true]);
    expect(ok.slice(3, -1).every((x) => !x)).toBe(true);
    expect(ok.at(-1)).toBe(true);
  });

  it('refuses the 61st in 2 minutes, even when spaced out', () => {
    // One every 1.8 s never trips the 5 s limit; 60 fit in 106.2 s.
    const at = Array.from({ length: 61 }, (_, i) => i * 1_800);
    const ok = run(at);
    expect(ok.slice(0, 60).every(Boolean)).toBe(true);
    expect(ok[60]).toBe(false);
    // Once the first falls out of the 2-minute window, one more is allowed.
    let times: number[] = [];
    for (const now of at.slice(0, 60)) times = admitShuffle(times, now).times;
    expect(admitShuffle(times, 120_001).ok).toBe(true);
  });

  it('the 10-minute window works on its own', () => {
    // With the owner's numbers, 60 per 2 minutes already caps 10 minutes at
    // 300; a lower 10-minute limit shows the third window is counted too.
    const limits = [...SHUFFLE_LIMITS.slice(0, 2), { count: 100, ms: 600_000 }];
    let times: number[] = [];
    const ok: boolean[] = [];
    for (let i = 0; i < 101; i++) {
      const r = admitShuffle(times, i * 2_500, limits);
      times = r.times;
      ok.push(r.ok);
    }
    expect(ok.slice(0, 100).every(Boolean)).toBe(true);
    expect(ok[100]).toBe(false);
  });

  it('keeps only the last 10 minutes of times', () => {
    const { times } = admitShuffle([1, 2, 3, 700_000], 700_001);
    expect(times).toEqual([700_000, 700_001]);
  });
});
