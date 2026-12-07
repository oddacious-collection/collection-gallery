/**
 * Shuffle and "Surprise me", M3 step 10 (PUB-09, PUB-10, D-83), and
 * "Something completely different" (discovery step 2).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import {
  MAX_AWAY,
  contextPosition,
  listContextCards,
  shufflePick,
  type ListContext,
} from '../src/public/catalog.ts';
import { SHUFFLE_CODE, newShuffleCode, shuffleOrder, shuffleSpot } from '../src/public/shuffle.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';
import {
  contextFromUrl,
  contextQuery,
  differentHref,
  scopeQuery,
} from '../../../apps/public/src/lib/context.ts';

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

describe('something completely different (away=, discovery step 2)', () => {
  let k = 0;
  const tag = () => `${Date.now().toString(36)}${(k++).toString(36)}`;

  async function filed(title: string, categoryIds: string[], status = 'public') {
    const it = await createItem(env.DB, { title: `${title} ${tag()}` }, ACTOR);
    await setItemCategories(env.DB, it.id, categoryIds, ACTOR);
    await insertMedia(it.id);
    if (status !== 'draft')
      await setItemStatus(env.DB, it.id, status as 'public' | 'private', ACTOR);
    return it;
  }

  /** The whole shuffled walk of a scope (one cycle). */
  async function walk(scope: ListContext): Promise<string[]> {
    const ctx = { ...scope, shuffle: { code: 'away1234', n: 1 } };
    return (await listContextCards(env.DB, ctx, 0, 100)).cards.map((c) => c.slug);
  }

  it('leaves out the away categories and everything under them; only public items', async () => {
    const rocks = await createCategory(env.DB, { name: `Away rocks ${tag()}` }, ACTOR);
    const slices = await createCategory(
      env.DB,
      { name: `Away slices ${tag()}`, parentId: rocks.id },
      ACTOR,
    );
    const books = await createCategory(env.DB, { name: `Away books ${tag()}` }, ACTOR);
    const rock = await filed('Away rock', [rocks.id]);
    const slice = await filed('Away slice', [slices.id]);
    const rockBook = await filed('Away rock book', [rocks.id, books.id]);
    const book = await filed('Away book', [books.id]);
    const privateBook = await filed('Away private book', [books.id], 'private');
    const draftBook = await filed('Away draft book', [books.id], 'draft');

    const different = await walk({ kind: 'all', away: [rocks.slug] });
    expect(different).toContain(book.slug);
    for (const s of [rock, slice, rockBook, privateBook, draftBook].map((i) => i.slug))
      expect(different).not.toContain(s);
    // No repeats in the walk, and the pick follows the same order.
    expect(new Set(different).size).toBe(different.length);
    expect(await shufflePick(env.DB, { kind: 'all', away: [rocks.slug] }, 'away1234', 1)).toBe(
      different[0],
    );
    // Within a list too: the books away from rocks.
    const inBooks = await walk({
      kind: 'category',
      slug: books.slug,
      descendants: true,
      away: [rocks.slug],
    });
    expect(inBooks).toEqual([book.slug]);
  });

  it('falls back to the same scope without away when nothing is left', async () => {
    const only = await createCategory(env.DB, { name: `Away only ${tag()}` }, ACTOR);
    const a = await filed('Away only a', [only.id]);
    const b = await filed('Away only b', [only.id]);
    await filed('Away only hidden', [only.id], 'private');
    const scope: ListContext = {
      kind: 'category',
      slug: only.slug,
      descendants: true,
      away: [only.slug],
    };
    const fallback = await walk(scope);
    expect([...fallback].sort()).toEqual([a.slug, b.slug].sort());
    expect(await shufflePick(env.DB, scope, 'away1234', 1)).toBe(fallback[0]);
    // The item page in that shuffle finds its place (the feed walks on).
    const ctx = { ...scope, shuffle: { code: 'away1234', n: 1 } };
    expect(await contextPosition(env.DB, ctx, fallback[1] ?? '')).toBe(1);
  });

  it('refuses bad slugs and more than three categories (no fallback)', async () => {
    const cat = await createCategory(env.DB, { name: `Away refuse ${tag()}` }, ACTOR);
    await filed('Away refuse item', [cat.id]);
    const scope = (away: string[]): ListContext => ({
      kind: 'category',
      slug: cat.slug,
      descendants: true,
      away,
    });
    expect(await shufflePick(env.DB, scope(['Not A Slug']), 'away1234', 1)).toBeNull();
    expect(await shufflePick(env.DB, scope(["x' OR 1=1 --"]), 'away1234', 1)).toBeNull();
    expect(
      await shufflePick(env.DB, scope(['a', 'b', 'c', 'd'].slice(0, MAX_AWAY + 1)), 'away1234', 1),
    ).toBeNull();
    expect(await shufflePick(env.DB, scope(['a', 'b', 'c']), 'away1234', 1)).not.toBeNull();
  });

  it('ordinary lists ignore away: it is no hidden list mode', async () => {
    const cat = await createCategory(env.DB, { name: `Away plain ${tag()}` }, ACTOR);
    const it = await filed('Away plain item', [cat.id]);
    const plain = await listContextCards(
      env.DB,
      { kind: 'category', slug: cat.slug, descendants: true, away: [cat.slug] },
      0,
      10,
    );
    expect(plain.cards.map((c) => c.slug)).toEqual([it.slug]);
  });
});

describe('the item page link (lib/context.ts)', () => {
  it('names each top-level category once, at most three; none gives the whole collection', () => {
    const trail = (...slugs: string[]) => ({ trail: slugs.map((slug) => ({ slug })) });
    expect(differentHref({ categories: [] })).toBe('/shuffle');
    expect(differentHref({ categories: [trail('meteorites', 'pallasites')] })).toBe(
      '/shuffle?away=meteorites',
    );
    expect(
      differentHref({
        categories: [
          trail('meteorites', 'pallasites'),
          trail('meteorites'),
          trail('books'),
          trail('maps'),
          trail('coins'),
        ],
      }),
    ).toBe('/shuffle?away=meteorites&away=books&away=maps');
  });

  it('reads away from the address: valid slugs only, at most three, and writes it back', () => {
    const ctx = contextFromUrl(
      new URL(
        'https://x.test/item/a?away=books&away=Bad%20Slug&away=books&away=maps&away=coins&away=gems&shuffle=abcd1234&n=2',
      ),
    );
    expect(ctx.away).toEqual(['books', 'maps', 'coins']);
    expect(contextQuery(ctx)).toBe('?away=books&away=maps&away=coins&shuffle=abcd1234&n=2');
    // "Another surprise" keeps walking the same "different" list.
    expect(scopeQuery(ctx)).toBe('?away=books&away=maps&away=coins');
  });
});
