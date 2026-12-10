/**
 * "More like this" (discovery step 1, core public/similar.ts): the score,
 * the order, and INV-1: only publicly visible items may appear in the row
 * or change it. Real D1 inside workerd; items are made through the admin
 * data layer, hidden kinds forced with SQL where the admin wouldn't allow
 * them (a "public" wishlist item), so the rule itself is what's tested.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import {
  createItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
} from '../src/admin/items.ts';
import {
  SIMILAR_ROW,
  orderSimilar,
  rarity,
  scoreSimilar,
  similarItems,
  similarRanking,
  type SimilarRow,
} from '../src/public/similar.ts';
import { ACTOR, insertMedia } from './db-helpers.ts';

let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

async function category(name: string, parentId: string | null = null): Promise<string> {
  const row = await createCategory(
    env.DB,
    { name: `${name} ${uid()}`, slug: `${name.toLowerCase()}-${uid()}`, parentId },
    ACTOR,
  );
  return row.id;
}

type Hidden = 'draft' | 'private' | 'wishlist' | 'trashed';

/** An item with a photo in `cats`, tagged `tags`; public unless `hidden` says how it isn't. */
async function item(
  cats: string[],
  tags: string[] = [],
  hidden?: Hidden,
): Promise<{ id: string; slug: string }> {
  const row = await createItem(env.DB, { title: `Similar test ${uid()}`, description: '' }, ACTOR);
  await insertMedia(row.id);
  await setItemCategories(env.DB, row.id, cats, ACTOR);
  if (tags.length > 0) await setItemTags(env.DB, row.id, tags, ACTOR);
  if (hidden === 'draft') return row;
  if (hidden === 'wishlist') {
    // A wishlist item can't be public (the items_wishlist_not_public check).
    await env.DB.prepare("UPDATE items SET kind = 'wishlist' WHERE id = ?").bind(row.id).run();
    return row;
  }
  await setItemStatus(env.DB, row.id, hidden === 'private' ? 'private' : 'public', ACTOR);
  if (hidden === 'trashed') await trashItem(env.DB, row.id, ACTOR);
  return row;
}

const HIDDEN: Hidden[] = ['draft', 'private', 'wishlist', 'trashed'];
const tag = (name: string) => `${name}${uid()}`;
const ranking = async (slug: string, now?: Date) => similarRanking(env.DB, slug, now);
const slugsOf = async (slug: string, now?: Date) => (await ranking(slug, now)).map((r) => r.slug);

describe('rarity: ln(N / n), clamped to 1–3', () => {
  it('counts common labels at their plain value and rare ones up to triple', () => {
    expect(rarity(100, 50)).toBe(1); // ln 2 = 0.69, clamped up
    expect(rarity(100, 37)).toBe(1);
    expect(rarity(100, 20)).toBeCloseTo(Math.log(5)); // 1.61
    expect(rarity(100, 10)).toBeCloseTo(Math.log(10)); // 2.30
    expect(rarity(100, 2)).toBe(3); // ln 50 = 3.9, clamped down
    expect(rarity(0, 0)).toBe(1);
    expect(rarity(31, 4)).toBeCloseTo(Math.log(31 / 4));
  });
});

describe('scoreSimilar (pure)', () => {
  const row = (slug: string, r: Partial<SimilarRow> = {}): SimilarRow => ({
    id: `id-${slug}`,
    slug,
    tags: [],
    cats: [],
    tree: [],
    ...r,
  });

  it('tags 3 ×, categories 2 ×, the best shared ancestor once, 1 ×; rarity among the rows', () => {
    // N = 100, so 2 carriers (rarity 3) and 4 carriers (ln 25 = 3.2, so 3) both count triple.
    const rows = [
      row('me', { tags: ['t'], cats: ['c'], tree: ['c', 'top'] }),
      row('tagged', { tags: ['t'], tree: ['top'] }),
      row('filed', { cats: ['c'], tree: ['c', 'top'] }),
      row('cousin', { tree: ['top'] }),
    ];
    const scores = Object.fromEntries(scoreSimilar('me', rows, 100).map((s) => [s.slug, s.score]));
    // tag 3×3 + ancestor "top" 1×3; the shared category isn't an ancestor too.
    expect(scores).toEqual({ tagged: 12, filed: 9, cousin: 3 });
  });

  it('a common label counts less than a rare one', () => {
    // N = 10: "common" is on 6 rows (ln(10/6) < 1, so 1×), "rare" on 2 (ln 5 = 1.61).
    const rows = [
      row('me', { tags: ['common', 'rare'] }),
      row('a', { tags: ['common'] }),
      row('b', { tags: ['common'] }),
      row('c', { tags: ['common'] }),
      row('d', { tags: ['common'] }),
      row('e', { tags: ['common'] }),
      row('f', { tags: ['rare'] }),
    ];
    const scores = new Map(scoreSimilar('me', rows, 10).map((s) => [s.slug, s.score]));
    expect(scores.get('a')).toBe(3);
    expect(scores.get('f')).toBeCloseTo(3 * Math.log(5), 5);
  });

  it('the ancestor counted is the rarest shared one, once', () => {
    const rows = [
      row('me', { cats: ['leaf'], tree: ['leaf', 'mid', 'top'] }),
      row('x', { tree: ['mid', 'top'] }),
      ...Array.from({ length: 8 }, (_, i) => row(`y${i}`, { tree: ['top'] })),
    ];
    // N = 20: "mid" on 2 rows (ln 10 = 2.30), "top" on 10 (ln 2 → 1).
    const x = scoreSimilar('me', rows, 20).find((s) => s.slug === 'x');
    expect(x?.score).toBeCloseTo(Math.log(10), 5);
  });

  it('nothing when the current item is not among the rows', () => {
    expect(scoreSimilar('me', [row('a', { tags: ['t'] })], 10)).toEqual([]);
  });
});

describe('orderSimilar', () => {
  const tied = Array.from({ length: 8 }, (_, i) => ({ slug: `s${i}`, score: 3 }));

  it('best first, whatever the shuffle', () => {
    const order = orderSimilar('me', [...tied, { slug: 'best', score: 9 }], new Date());
    expect(order[0]?.slug).toBe('best');
  });

  it('ties are stable within a day and change from day to day', () => {
    const morning = orderSimilar('me', tied, new Date('2026-12-10T00:00:01Z')).map((s) => s.slug);
    const night = orderSimilar('me', tied, new Date('2026-12-10T23:59:59Z')).map((s) => s.slug);
    expect(night).toEqual(morning);
    const days = new Set(
      Array.from({ length: 10 }, (_, d) =>
        orderSimilar('me', tied, new Date(Date.UTC(2026, 11, 10 + d)))
          .map((s) => s.slug)
          .join(),
      ),
    );
    expect(days.size).toBeGreaterThan(1);
  });
});

// Many items made through the admin layer: slow on a busy machine.
describe('similarRanking (D1)', { timeout: 60_000 }, () => {
  it('tags beat categories, categories beat ancestors; the item itself and unrelated items are left out', async () => {
    const top = await category('Top');
    const sub = await category('Sub', top);
    const other = await category('Other', top);
    const deeper = await category('Deeper', sub);
    const elsewhere = await category('Elsewhere');
    const t = tag('Shared');
    const me = await item([sub], [t]);
    const tagged = await item([other], [t]);
    const filed = await item([sub]);
    const below = await item([deeper]);
    const cousin = await item([other]);
    const stranger = await item([elsewhere], [tag('Own')]);

    const order = await slugsOf(me.slug);
    expect(order[0]).toBe(tagged.slug);
    expect(order[1]).toBe(filed.slug);
    // Below this item's category, and beside it in the same top category:
    // matches through the tree, after the closer ones.
    expect(order.slice(2).sort()).toEqual([below.slug, cousin.slug].sort());
    expect(order).not.toContain(me.slug);
    expect(order).not.toContain(stranger.slug);
  });

  it('never lists a draft, private, wishlist or trashed item, even one sharing every label', async () => {
    const cat = await category('Hidden');
    const t1 = tag('Hid');
    const t2 = tag('Den');
    const me = await item([cat], [t1, t2]);
    const shown = await item([cat], [t1]);
    const hidden = await Promise.all(HIDDEN.map((h) => item([cat], [t1, t2], h)));

    const order = await slugsOf(me.slug);
    expect(order).toEqual([shown.slug]);
    for (const h of hidden) expect(order).not.toContain(h.slug);
  });

  it('hidden items never change the row: same items, same order, same scores', async () => {
    const cat = await category('Influence');
    const rare = tag('Rare');
    const common = tag('Common');
    const me = await item([cat], [rare, common]);
    await item([cat], [rare]);
    await Promise.all(Array.from({ length: 3 }, () => item([cat], [common])));
    const before = await ranking(me.slug, new Date('2026-12-10T12:00:00Z'));
    expect(before.length).toBe(4);

    // Hidden items carrying both tags and the category, several of each kind.
    for (const h of HIDDEN) {
      await Promise.all(Array.from({ length: 2 }, () => item([cat], [rare, common], h)));
    }
    const after = await ranking(me.slug, new Date('2026-12-10T12:00:00Z'));
    expect(after).toEqual(before);

    // Control: the same tags on PUBLIC items do change the scores, so the
    // check above would notice hidden ones being counted.
    await Promise.all(Array.from({ length: 6 }, async () => item([await category('Far')], [rare])));
    const withPublic = await ranking(me.slug, new Date('2026-12-10T12:00:00Z'));
    const scoreOf = (list: typeof before, slug: string) => list.find((r) => r.slug === slug)?.score;
    const first = before[0]?.slug ?? '';
    expect(scoreOf(withPublic, first)).toBeLessThan(scoreOf(before, first) ?? 0);
  });

  it('a trashed tag links nothing', async () => {
    const t = tag('Trashed');
    const me = await item([await category('Own')], [t]);
    const other = await item([await category('Own')], [t]);
    expect(await slugsOf(me.slug)).toEqual([other.slug]);
    await env.DB.prepare(
      'UPDATE tags SET deleted_at = ? WHERE id IN (SELECT tag_id FROM item_tags WHERE item_id = ?)',
    )
      .bind(new Date().toISOString(), me.id)
      .run();
    expect(await slugsOf(me.slug)).toEqual([]);
  });

  it('nothing for an item that shares nothing, an unknown slug or a hidden item', async () => {
    const lonely = await item([await category('Lonely')], [tag('Alone')]);
    expect(await similarItems(env.DB, lonely.slug)).toEqual({ cards: [], total: 0 });
    expect(await similarItems(env.DB, 'no-such-item')).toEqual({ cards: [], total: 0 });

    const cat = await category('Pair');
    const t = tag('Pair');
    await item([cat], [t]);
    for (const h of HIDDEN) {
      const hidden = await item([cat], [t], h);
      expect(await similarItems(env.DB, hidden.slug)).toEqual({ cards: [], total: 0 });
    }
  });
});

describe('similarItems', { timeout: 60_000 }, () => {
  it('the row: up to 6 cards in ranking order, the full count, no internal IDs', async () => {
    const cat = await category('Row');
    const t = tag('Row');
    const me = await item([cat], [t]);
    const others = await Promise.all(Array.from({ length: 8 }, () => item([cat], [t])));

    const now = new Date('2026-12-10T12:00:00Z');
    const order = await ranking(me.slug, now);
    const row = await similarItems(env.DB, me.slug, { now });
    expect(row.total).toBe(8);
    expect(row.cards.map((c) => c.slug)).toEqual(order.slice(0, SIMILAR_ROW).map((r) => r.slug));
    expect(row.cards.every((c) => c.title.startsWith('Similar test '))).toBe(true);
    const json = JSON.stringify(row);
    for (const o of [me, ...others]) expect(json).not.toContain(o.id);

    const full = await similarItems(env.DB, me.slug, { limit: 48, withCategories: true, now });
    expect(full.cards.map((c) => c.slug)).toEqual(order.map((r) => r.slug));
    expect(full.cards[0]?.categories.length).toBe(1);
  });
});
