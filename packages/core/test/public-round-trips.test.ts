/**
 * Phone speed after Train 5 (NFR-01): on an edge-cache miss a public page
 * waits for its database round trips one after another, so the catalog reads
 * what a page needs in as few sequential round trips as it can (lists, item
 * pages and covers: one). These tests count them with a recorder around the
 * D1 binding, and check that the one-round-trip paths give exactly the same
 * items, order, counts and details as looking each item up on its own, with
 * nothing hidden (draft, private, wishlist, trashed) among them (INV-1).
 */
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import {
  createItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
} from '../src/admin/items.ts';
import { beginUpload, finalizeUpload, storeUploadPart } from '../src/admin/media.ts';
import {
  LIST_SORTS,
  categoryCovers,
  contextPosition,
  getPublicItemDetail,
  listCategoryIndex,
  listContextCards,
  listContextItems,
  listPublicCategories,
  type ListContext,
} from '../src/public/index.ts';
import { publicCardsFor, searchResultIds } from '../src/public/catalog.ts';
import { getPublicSettings } from '../src/public/index.ts';
import { getPublicPage } from '../src/public/pages.ts';
import { LICENSE_INFO } from '../src/licenses.ts';
import type { PlannedPart } from '../src/media/index.ts';
import { ACTOR } from './db-helpers.ts';
import { makeJpeg, makeWebp } from './image-fixtures.ts';

let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

/**
 * A recorder around the D1 binding: every query's start and end, in order,
 * so `sequential()` is the longest chain of queries where each started only
 * after the one before it ended: the round trips a page waits for in turn.
 * Each query is held back a few milliseconds before it runs, as a network
 * hop would, so queries started together are seen as together.
 */
function recorder(db: D1Database) {
  let tick = 0;
  const calls: Array<{ start: number; end: number }> = [];
  const timed =
    <A extends unknown[], R>(run: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      const call = { start: ++tick, end: Infinity };
      calls.push(call);
      await new Promise((r) => setTimeout(r, 5));
      try {
        return await run(...args);
      } finally {
        call.end = ++tick;
      }
    };
  const statement = (s: D1PreparedStatement): D1PreparedStatement =>
    new Proxy(s, {
      get(target, prop) {
        const value: unknown = Reflect.get(target, prop, target);
        if (typeof value !== 'function') return value;
        if (prop === 'bind') {
          return (...args: unknown[]) =>
            statement((value as (...a: unknown[]) => D1PreparedStatement).apply(target, args));
        }
        const fn = (value as (...a: unknown[]) => unknown).bind(target);
        return ['all', 'first', 'run', 'raw'].includes(String(prop))
          ? timed(fn as (...a: unknown[]) => Promise<unknown>)
          : fn;
      },
    });
  const wrapped = new Proxy(db, {
    get(target, prop) {
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== 'function') return value;
      const fn = (value as (...a: unknown[]) => unknown).bind(target);
      if (prop === 'prepare') return (q: string) => statement(fn(q) as D1PreparedStatement);
      if (prop === 'batch') return timed(fn as (...a: unknown[]) => Promise<unknown>);
      return fn;
    },
  });
  return {
    db: wrapped,
    queries: () => calls.length,
    sequential(): number {
      const depth = new Map<(typeof calls)[number], number>();
      for (const c of [...calls].sort((a, b) => a.start - b.start)) {
        let d = 1;
        for (const p of calls) if (p.end < c.start) d = Math.max(d, (depth.get(p) ?? 1) + 1);
        depth.set(c, d);
      }
      return Math.max(0, ...depth.values());
    },
  };
}

async function addPhoto(itemId: string): Promise<string> {
  const { uploadId, parts } = await beginUpload(env.DB, itemId, { width: 1000, height: 800 });
  for (const p of parts as PlannedPart[]) {
    const bytes = p.format === 'image/jpeg' ? makeJpeg(p) : makeWebp(p);
    await storeUploadPart(env.DB, env, uploadId, p.name, bytes, 'Insignificant Nobody');
  }
  return (await finalizeUpload(env.DB, env, uploadId, '', ACTOR)).mediaId;
}

async function category(name: string, parentId: string | null = null) {
  return createCategory(
    env.DB,
    { name, slug: `${name.toLowerCase().replace(/\W+/g, '-')}-${uid()}`, parentId },
    ACTOR,
  );
}

type Hidden = 'draft' | 'private' | 'wishlist' | 'trashed';

async function item(
  title: string,
  categoryIds: string[],
  postedAt: string,
  hidden?: Hidden,
  tags: string[] = [],
) {
  const row = await createItem(
    env.DB,
    {
      title,
      description: `About ${title}.`,
      postedAt,
      ...(hidden === 'wishlist' ? { kind: 'wishlist' as const } : {}),
    },
    ACTOR,
  );
  const mediaId = await addPhoto(row.id);
  await setItemCategories(env.DB, row.id, categoryIds, ACTOR);
  if (tags.length) await setItemTags(env.DB, row.id, tags, ACTOR);
  if (hidden === 'private') await setItemStatus(env.DB, row.id, 'private', ACTOR);
  if (!hidden || hidden === 'trashed') await setItemStatus(env.DB, row.id, 'public', ACTOR);
  if (hidden === 'trashed') await trashItem(env.DB, row.id, ACTOR);
  return { ...row, mediaId };
}

/**
 * A collection with two subcategories: five public items (two sharing a
 * posting time, so the order's tie-break counts) and one item of each hidden
 * kind, each hidden one newer than every public one and filed in the same
 * places, with the same tag.
 */
async function collection() {
  const top = await category(`Speed ${uid()}`);
  const left = await category(`Left ${uid()}`, top.id);
  const right = await category(`Right ${uid()}`, top.id);
  const tag = `fast-${uid()}`;
  const shown = [
    await item('Delta', [left.id], '2026-03-01T00:00:00.000Z', undefined, [tag]),
    await item('alpha', [right.id], '2026-03-02T00:00:00.000Z'),
    await item('Charlie', [left.id, right.id], '2026-03-03T00:00:00.000Z', undefined, [tag]),
    await item('bravo', [top.id], '2026-03-03T00:00:00.000Z'),
    await item('Echo', [right.id], '2026-03-05T00:00:00.000Z', undefined, [tag]),
  ];
  const hidden = await Promise.all(
    (['draft', 'private', 'wishlist', 'trashed'] as const).map((h, i) =>
      item(`Hidden ${h}`, [left.id, right.id], `2026-04-0${i + 1}T00:00:00.000Z`, h, [tag]),
    ),
  );
  return { top, left, right, tag, shown, hidden };
}

// One collection for every test (building it takes a few seconds).
let c: Awaited<ReturnType<typeof collection>>;
beforeAll(async () => {
  c = await collection();
});

describe('sequential database round trips (NFR-01)', () => {
  it('a list page with its details, a card page, an item page and covers each take one', async () => {
    const { top, shown } = c;
    const ctx: ListContext = { kind: 'category', slug: top.slug, descendants: true };
    const cases: Array<[string, (db: D1Database) => Promise<unknown>]> = [
      ['feed page', (db) => listContextItems(db, ctx, 0, 3)],
      ['card page', (db) => listContextCards(db, ctx, 0, 3)],
      [
        'card page, category sort',
        (db) => listContextCards(db, { ...ctx, sort: 'category' }, 0, 3),
      ],
      ['item page', (db) => getPublicItemDetail(db, shown[0]?.slug ?? '')],
      ['subcategory covers', (db) => categoryCovers(db, { childrenOf: top.slug })],
      ['covers by slug', (db) => categoryCovers(db, [top.slug])],
      [
        'cards for IDs',
        (db) =>
          publicCardsFor(
            db,
            shown.map((s) => s.id),
            true,
          ),
      ],
    ];
    for (const [label, run] of cases) {
      const r = recorder(env.DB);
      await run(r.db);
      expect([label, r.sequential()]).toEqual([label, 1]);
      expect(r.queries()).toBeGreaterThan(1);
    }
  });

  it('a category page with its full list still takes one round trip (D-221)', async () => {
    const ctx = { kind: 'category', slug: c.top.slug, descendants: true } as const;
    const r = recorder(env.DB);
    await Promise.all([listContextItems(r.db, ctx, 0, 6), listCategoryIndex(r.db, ctx)]);
    expect(r.sequential()).toBe(1);
  });

  it('a page that shares its category list reads it once', async () => {
    const { top } = c;
    const ctx: ListContext = { kind: 'category', slug: top.slug, descendants: true };
    const plain = recorder(env.DB);
    await listContextItems(plain.db, ctx, 0, 3);
    const shared = recorder(env.DB);
    const categories = listPublicCategories(shared.db);
    const [a, b] = await Promise.all([
      categories,
      listContextItems(shared.db, ctx, 0, 3, { categories }),
    ]);
    expect(shared.queries()).toBe(plain.queries());
    expect(shared.sequential()).toBe(1);
    expect(b).toEqual(await listContextItems(env.DB, ctx, 0, 3));
    expect(a).toEqual(await listPublicCategories(env.DB));
  });
});

describe('static pages and search (NFR-01, Train 7)', () => {
  const SITE = { owner: 'Pen Name', domain: 'example.org', license: LICENSE_INFO['cc-by-nc'] };

  it('a static page reads its text alongside the settings: one round trip', async () => {
    const r = recorder(env.DB);
    const page = await getPublicPage(
      r.db,
      'about',
      getPublicSettings(r.db).then(() => SITE),
    );
    expect([r.sequential(), r.queries()]).toEqual([1, 2]);
    expect(page).toEqual(await getPublicPage(env.DB, 'about', SITE));
  });

  it("a search's page takes one round trip once its list is known, and two with the search", async () => {
    const ctx: ListContext = { kind: 'search', q: 'about', category: c.top.slug };
    const searchIds = await searchResultIds(env.DB, ctx);
    expect(searchIds.length).toBe(c.shown.length);
    for (const run of [
      (db: D1Database) => listContextCards(db, { ...ctx, searchIds }, 0, 3),
      (db: D1Database) => listContextItems(db, { ...ctx, searchIds }, 0, 3),
    ]) {
      const r = recorder(env.DB);
      await run(r.db);
      expect(r.sequential()).toBe(1);
    }
    const r = recorder(env.DB);
    const ids = await searchResultIds(r.db, ctx);
    await listContextCards(r.db, { ...ctx, searchIds: ids }, 0, 3);
    expect(r.sequential()).toBe(2);
  });

  it("a remembered search's pages are the search's own, hidden items left out (INV-1)", async () => {
    const secrets = c.hidden.flatMap((h) => [h.slug, h.id, h.mediaId]);
    for (const sort of LIST_SORTS) {
      const ctx: ListContext = { kind: 'search', q: 'about', category: c.top.slug, sort };
      const found = await searchResultIds(env.DB, ctx);
      // As if remembered a while ago: the hidden items were public then, in
      // among the others, and one has since been deleted outright.
      const hiddenIds = c.hidden.map((h) => h.id);
      const remembered = [hiddenIds[0] ?? '', ...found.slice(0, 2), ...hiddenIds.slice(1)]
        .concat(found.slice(2))
        .concat(['no-such-item']);
      // The search run afresh (no list): the code path from before this change.
      const fresh = await listContextCards(env.DB, ctx, 0, 100);
      expect(fresh.cards.map((x) => x.slug)).toEqual(
        (await publicCardsFor(env.DB, found)).map((x) => x.slug),
      );
      for (const list of [found, remembered]) {
        const withList: ListContext = { ...ctx, searchIds: list };
        const cards: string[] = [];
        const feed: string[] = [];
        for (let offset = 0; offset < found.length + 2; offset += 2) {
          const [page, items] = await Promise.all([
            listContextCards(env.DB, withList, offset, 2),
            listContextItems(env.DB, withList, offset, 2),
          ]);
          const freshPage = await listContextCards(env.DB, ctx, offset, 2);
          expect([sort, page]).toEqual([sort, freshPage]);
          expect([page.total, items.total]).toEqual([found.length, found.length]);
          cards.push(...page.cards.map((x) => x.slug));
          feed.push(...items.items.map((x) => x.slug));
          for (const x of items.items) expect(x).toEqual(await getPublicItemDetail(env.DB, x.slug));
          const json = JSON.stringify([page, items]);
          for (const secret of secrets) expect(json).not.toContain(secret);
        }
        expect([sort, cards]).toEqual([sort, fresh.cards.map((x) => x.slug)]);
        expect(feed).toEqual(cards);
      }
    }
  });
});

describe('the one-round-trip lists give the same answers (INV-1)', () => {
  /** Every sort of a list, page by page, against the whole list and each item's own lookups. */
  async function check(base: ListContext, withDetails: boolean) {
    const secrets = c.hidden.flatMap((h) => [h.slug, h.id, h.mediaId]);
    for (const sort of LIST_SORTS.filter((s) => s !== 'best')) {
      const ctx: ListContext = { ...base, sort };
      const whole = await listContextCards(env.DB, ctx, 0, 100);
      expect(whole.total).toBe(whole.cards.length);
      // The order matches each item's own position in the list.
      const positions = await Promise.all(
        whole.cards.map((card) => contextPosition(env.DB, ctx, card.slug)),
      );
      expect([sort, positions]).toEqual([sort, whole.cards.map((_, i) => i)]);
      // Pages of two, as cards and as the feed, put back together, are the whole list.
      const cards: string[] = [];
      const feed: string[] = [];
      for (let offset = 0; offset < whole.total + 2; offset += 2) {
        const [page, items] = await Promise.all([
          listContextCards(env.DB, ctx, offset, 2),
          listContextItems(env.DB, ctx, offset, 2),
        ]);
        expect([page.total, items.total]).toEqual([whole.total, whole.total]);
        cards.push(...page.cards.map((x) => x.slug));
        feed.push(...items.items.map((x) => x.slug));
        if (withDetails) {
          // Each feed item is exactly its own item page; each card has its photo.
          for (const x of items.items) expect(x).toEqual(await getPublicItemDetail(env.DB, x.slug));
          for (const card of page.cards) {
            const detail = await getPublicItemDetail(env.DB, card.slug);
            expect([card.title, card.cover]).toEqual([detail?.title, detail?.media[0] ?? null]);
          }
        }
        const json = JSON.stringify([page, items]);
        for (const secret of secrets) expect(json).not.toContain(secret);
      }
      expect(cards).toEqual(whole.cards.map((x) => x.slug));
      expect(feed).toEqual(cards);
    }
  }

  it('a category with its subcategories, every sort', async () => {
    await check({ kind: 'category', slug: c.top.slug, descendants: true }, true);
    // Newest first: the five public items, the slug breaking the tie.
    const newest = await listContextCards(
      env.DB,
      { kind: 'category', slug: c.top.slug, descendants: true },
      0,
      100,
    );
    const tied = [c.shown[2]?.slug ?? '', c.shown[3]?.slug ?? ''].sort().reverse();
    expect(newest.cards.map((x) => x.slug)).toEqual([
      c.shown[4]?.slug,
      ...tied,
      c.shown[1]?.slug,
      c.shown[0]?.slug,
    ]);
    for (const h of c.hidden) expect(await getPublicItemDetail(env.DB, h.slug)).toBeNull();
  });

  it('items filed directly in a category, every sort', async () => {
    await check({ kind: 'category', slug: c.top.slug, descendants: false }, false);
  });

  it('a filtered list (a tag), every sort', async () => {
    await check(
      { kind: 'category', slug: c.top.slug, descendants: true, filters: { tags: [c.tag] } },
      true,
    );
  });

  it("covers for a category's subcategories (or the top level) match covers by slug", async () => {
    const { top, left, right } = c;
    const empty = await category(`Empty ${uid()}`, top.id);
    const bySlug = await categoryCovers(env.DB, [left.slug, right.slug, empty.slug]);
    const below = await categoryCovers(env.DB, { childrenOf: top.slug });
    expect([...below.keys()].sort()).toEqual([left.slug, right.slug].sort());
    expect(below).toEqual(bySlug);
    // Each cover is a public item's photo: the newest public one filed there.
    expect(below.get(right.slug)).toEqual(
      (
        await getPublicItemDetail(
          env.DB,
          (
            await listContextCards(
              env.DB,
              { kind: 'category', slug: right.slug, descendants: true },
              0,
              1,
            )
          ).cards[0]?.slug ?? '',
        )
      )?.media[0],
    );
    const topLevel = await categoryCovers(env.DB, { childrenOf: null });
    expect(topLevel.get(top.slug)).toEqual(
      (await categoryCovers(env.DB, [top.slug])).get(top.slug),
    );
    expect(topLevel.has(left.slug)).toBe(false);
    expect((await categoryCovers(env.DB, { childrenOf: 'not a slug' })).size).toBe(0);
  });
});
