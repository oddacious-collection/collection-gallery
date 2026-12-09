/**
 * Remembered searches (R-14): search words in item, feed and slideshow
 * addresses no longer run the search outside the search limit. Real D1 and
 * the runtime's real Cache API inside workerd.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import {
  contextPosition,
  listContextCards,
  shufflePick,
  type ListContext,
} from '../src/public/catalog.ts';
import {
  SEARCH_MEMORY_SECONDS,
  rememberSearch,
  searchSignature,
  type SearchMemoryDeps,
} from '../src/public/search-memory.ts';
import {
  VISITOR_LIMITS,
  decide,
  emptyState,
  isRecentSearch,
  noteRecentSearch,
  type ActionState,
} from '../src/visitor-limit.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';

let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;
const ORIGIN = 'https://gallery.test';

/** Public items whose titles hold `word`, filed in one new category. */
async function items(word: string, count: number, hidden = 0) {
  const cat = await createCategory(env.DB, { name: `Memory ${uid()}` }, ACTOR);
  const made: Array<{ id: string; slug: string }> = [];
  for (let i = 0; i < count + hidden; i++) {
    const it = await createItem(
      env.DB,
      {
        title: `${word} specimen ${i}`,
        postedAt: `2026-01-${String(i + 1).padStart(2, '0')}T00:00:00.000Z`,
      },
      ACTOR,
    );
    await setItemCategories(env.DB, it.id, [cat.id], ACTOR);
    await insertMedia(it.id);
    await setItemStatus(env.DB, it.id, i < count ? 'public' : 'private', ACTOR);
    made.push(it);
  }
  return { cat, made: made.slice(0, count), hidden: made.slice(count) };
}

/** A visitor's search limit as the limiter applies it, counting the keys it is asked about. */
function limiter(cache: Cache | null) {
  const asked: string[] = [];
  let refuse = false;
  const deps: SearchMemoryDeps = {
    cache,
    origin: ORIGIN,
    allowed: (key) => {
      asked.push(key);
      return Promise.resolve(!refuse);
    },
  };
  return {
    deps,
    asked,
    refuseFromNow: () => {
      refuse = true;
    },
  };
}

const freshCache = () => caches.open(`search-memory-${uid()}`);

describe('remembered searches (R-14)', () => {
  it('a new search always asks the limit; a remembered one never does', async () => {
    const word = `xenolith${uid()}`;
    const { made } = await items(word, 3);
    const cache = await freshCache();
    const v = limiter(cache);
    const ctx: ListContext = { kind: 'search', q: word };

    const first = await rememberSearch(env.DB, ctx, v.deps);
    expect(first.ok && first.ran).toBe(true);
    expect(v.asked).toHaveLength(1);
    expect(v.asked[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(first.ok && first.context.searchIds).toHaveLength(3);

    // Paging, the same words typed differently, the item and feed pages: remembered.
    for (const q of [word, ` ${word.toUpperCase()}! `]) {
      const again = await rememberSearch(env.DB, { kind: 'search', q }, v.deps);
      expect(again.ok && again.ran).toBe(false);
    }
    expect(v.asked).toHaveLength(1);
    // Even once the visitor is over the limit, what they already searched still shows.
    v.refuseFromNow();
    const paging = await rememberSearch(env.DB, ctx, v.deps);
    expect(paging.ok).toBe(true);
    if (!paging.ok) return;
    const page2 = await listContextCards(env.DB, paging.context, 2, 2);
    expect(page2.total).toBe(3);
    expect(page2.cards).toHaveLength(1);
    expect(made.map((m) => m.slug)).toContain(page2.cards[0]?.slug);
    expect(v.asked).toHaveLength(1);

    // A new search (other words, a filter, a category, a sort) asks, and is refused.
    for (const other of [
      { kind: 'search', q: `${word} specimen` },
      { kind: 'search', q: word, sort: 'title' },
      { kind: 'search', q: word, filters: { tags: ['iron'] } },
      { kind: 'search', q: word, category: 'meteorites' },
    ] as ListContext[]) {
      expect(await rememberSearch(env.DB, other, v.deps)).toEqual({ ok: false });
    }
    expect(v.asked).toHaveLength(5);
  });

  it('a refused search runs nothing and remembers nothing', async () => {
    const word = `basalt${uid()}`;
    await items(word, 1);
    const cache = await freshCache();
    const v = limiter(cache);
    v.refuseFromNow();
    expect(await rememberSearch(env.DB, { kind: 'search', q: word }, v.deps)).toEqual({
      ok: false,
    });
    const later = limiter(cache);
    const next = await rememberSearch(env.DB, { kind: 'search', q: word }, later.deps);
    expect(next.ok && next.ran).toBe(true);
    expect(later.asked).toHaveLength(1);
  });

  it('not a search (or no words): nothing asked, nothing changed', async () => {
    const v = limiter(await freshCache());
    for (const ctx of [
      { kind: 'all' },
      { kind: 'category', slug: 'rocks', descendants: true },
      { kind: 'search', q: '!!! ???' },
    ] as ListContext[]) {
      const r = await rememberSearch(env.DB, ctx, v.deps);
      expect(r).toEqual({ ok: true, context: ctx, ran: false });
    }
    expect(v.asked).toEqual([]);
  });

  it('every use rechecks visibility: an item hidden after the search is gone at once (INV-1)', async () => {
    const word = `gabbro${uid()}`;
    const { made } = await items(word, 3);
    const v = limiter(await freshCache());
    const r = await rememberSearch(env.DB, { kind: 'search', q: word }, v.deps);
    if (!r.ok) throw new Error('refused');
    const hide = made[1];
    if (!hide) throw new Error('no item');
    await setItemStatus(env.DB, hide.id, 'private', ACTOR);

    const again = await rememberSearch(env.DB, { kind: 'search', q: word }, v.deps);
    if (!again.ok) throw new Error('refused');
    expect(again.ran).toBe(false);
    const page = await listContextCards(env.DB, again.context, 0, 10);
    expect(page.total).toBe(2);
    expect(page.cards.map((c) => c.slug)).not.toContain(hide.slug);
    expect(await contextPosition(env.DB, again.context, hide.slug)).toBeNull();
    for (let k = 1; k <= 4; k++)
      expect(await shufflePick(env.DB, again.context, 'mem12345', k)).not.toBe(hide.slug);
  });

  it('gives the same pages as searching each time, in every sort', async () => {
    const word = `dunite${uid()}`;
    await items(word, 5, 2);
    for (const sort of ['best', 'newest', 'oldest', 'title', 'title-desc'] as const) {
      const ctx: ListContext = { kind: 'search', q: word, sort };
      const r = await rememberSearch(env.DB, ctx, limiter(await freshCache()).deps);
      if (!r.ok) throw new Error('refused');
      for (const [off, lim] of [
        [0, 2],
        [2, 2],
        [4, 2],
      ] as const) {
        const plain = await listContextCards(env.DB, ctx, off, lim);
        const kept = await listContextCards(env.DB, r.context, off, lim);
        expect(kept).toEqual(plain);
      }
    }
  });

  it('forgets after SEARCH_MEMORY_SECONDS; a broken or missing cache just asks each time', async () => {
    const word = `peridot${uid()}`;
    await items(word, 1);
    const cache = await freshCache();
    let now = Date.now();
    const v = limiter(cache);
    const deps = { ...v.deps, now: () => now };
    await rememberSearch(env.DB, { kind: 'search', q: word }, deps);
    now += (SEARCH_MEMORY_SECONDS - 1) * 1000;
    await rememberSearch(env.DB, { kind: 'search', q: word }, deps);
    expect(v.asked).toHaveLength(1);
    now += 2000;
    await rememberSearch(env.DB, { kind: 'search', q: word }, deps);
    expect(v.asked).toHaveLength(2);

    const none = limiter(null);
    await rememberSearch(env.DB, { kind: 'search', q: word }, none.deps);
    await rememberSearch(env.DB, { kind: 'search', q: word }, none.deps);
    expect(none.asked).toHaveLength(2);

    const broken = {
      match: () => Promise.reject(new Error('down')),
      put: () => Promise.reject(new Error('down')),
    } as unknown as Cache;
    const b = limiter(broken);
    const r = await rememberSearch(env.DB, { kind: 'search', q: word }, b.deps);
    expect(r.ok && r.ran).toBe(true);
    expect(b.asked).toHaveLength(1);
  });

  it('Surprise me (count: false) never asks, and remembers for the pages that follow', async () => {
    const word = `obsidian${uid()}`;
    await items(word, 2);
    const cache = await freshCache();
    const v = limiter(cache);
    const r = await rememberSearch(env.DB, { kind: 'search', q: word }, v.deps, { count: false });
    expect(r.ok && r.ran).toBe(true);
    const next = await rememberSearch(env.DB, { kind: 'search', q: word }, v.deps);
    expect(next.ok && next.ran).toBe(false);
    expect(v.asked).toEqual([]);
  });

  it('without the Cache API (staging, behind Access), the limiter counts each search once', async () => {
    // The visitor's limiter as lib/visitor-limiter.ts runs it: a key it saw
    // in the last few minutes is not counted again.
    const word = `tektite${uid()}`;
    await items(word, 2);
    let state: ActionState = emptyState();
    let counted = 0;
    const now = Date.now();
    const deps: SearchMemoryDeps = {
      cache: null,
      origin: ORIGIN,
      allowed: (key) => {
        if (isRecentSearch(state, key, now)) return Promise.resolve(true);
        counted++;
        const d = decide(state, now, VISITOR_LIMITS.search);
        state = d.ok ? noteRecentSearch(d.state, key, now) : d.state;
        return Promise.resolve(d.ok);
      },
    };
    // The search page, then 20 item and feed pages of the same search.
    for (let i = 0; i < 21; i++) {
      const r = await rememberSearch(env.DB, { kind: 'search', q: word }, deps);
      expect(r.ok).toBe(true);
    }
    expect(counted).toBe(1);
    // Twelve new searches at once: the limit still bites.
    const answers = [];
    for (let i = 0; i < 12; i++)
      answers.push((await rememberSearch(env.DB, { kind: 'search', q: `${word} ${i}` }, deps)).ok);
    expect(answers.filter((ok) => !ok).length).toBeGreaterThan(0);
  });

  it('signatures: words as the engine sees them; filters in any order are one search', () => {
    expect(searchSignature({ kind: 'search', q: 'Iron  meteorite' })).toBe(
      searchSignature({ kind: 'search', q: ' iron, METEORITE ' }),
    );
    expect(searchSignature({ kind: 'search', q: 'iron', filters: { tags: ['a', 'b'] } })).toBe(
      searchSignature({ kind: 'search', q: 'iron', filters: { tags: ['b', 'a'] } }),
    );
    expect(searchSignature({ kind: 'search', q: 'iron', sort: 'best' })).toBe(
      searchSignature({ kind: 'search', q: 'iron' }),
    );
    expect(searchSignature({ kind: 'search', q: 'iron' })).not.toBe(
      searchSignature({ kind: 'search', q: 'iron', category: 'meteorites' }),
    );
    expect(searchSignature({ kind: 'all' })).toBeNull();
  });
});
