/**
 * Admin browsing (Train 1): "Needs fixing" marks, the item list's new filters
 * (Needs fixing, Missing → Tags, filed directly here, newest first), the
 * review scroll's defaults, Browse's counts over the category tree, the
 * dashboard count, and the editor's way back (Train 1; Publish and the other
 * status buttons returning there, Train 12).
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  browseStatusCounts,
  browseTiles,
  changedNote,
  categoryNamesForItems,
  categoryTrail,
  coverImages,
  parseBrowseTarget,
  returnAfterChange,
  safeReturnPath,
  uncategorizedTile,
} from '../src/admin/browse.ts';
import { createCategory } from '../src/admin/categories.ts';
import { collectionSummary } from '../src/admin/dashboard.ts';
import { DomainError } from '../src/admin/domain-error.ts';
import { clearFixMark, fixMarksFor, getFixMark, setFixMark } from '../src/admin/fix-marks.ts';
import {
  ADMIN_LIST_PAGE,
  adminListHref,
  adminListPageSize,
  parseAdminListQuery,
  parseScrollQuery,
  scrollHref,
  searchAdminItems,
  type AdminListQuery,
} from '../src/admin/item-list.ts';
import { approveOne } from '../src/admin/post-queue.ts';
import {
  createItem,
  restoreItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
} from '../src/admin/items.ts';
import { purgeItemNow } from '../src/admin/purge.ts';
import { trashTag } from '../src/admin/tags.ts';
import { exportDatabase } from '../src/backup/export.ts';
import { randomKey } from '../src/ids.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = (s: string) => `${s} ${++n}`;
const ids = async (q: AdminListQuery) =>
  (await searchAdminItems(env.DB, q, 500)).rows.map((r) => r.id);
const list = (s: string) => parseAdminListQuery(new URLSearchParams(s));

async function rejects(p: Promise<unknown>): Promise<unknown> {
  return p.then(
    () => null,
    (e: unknown) => e,
  );
}

/** A photo with one public size, as the uploader leaves it. */
async function photo(itemId: string, width = 400): Promise<string> {
  const mediaId = await insertMedia(itemId);
  const key = randomKey();
  await env.DB.prepare(
    `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
     VALUES (?, ?, 'image', ?, ?, 'image/webp', 1)`,
  )
    .bind(key, mediaId, width, Math.round(width * 0.75))
    .run();
  return key;
}

describe('"Needs fixing" marks', () => {
  it('sets, edits and clears a mark, keeping when it was first marked, in the audit log', async () => {
    const item = await createItem(env.DB, { title: uniq('Fix me') }, ACTOR);
    expect(await getFixMark(env.DB, item.id)).toBeNull();

    const first = await setFixMark(
      env.DB,
      item.id,
      '  Photo is blurry  ',
      ACTOR,
      new Date('2026-12-01T10:00:00Z'),
    );
    expect(first).toEqual({ note: 'Photo is blurry', markedAt: '2026-12-01T10:00:00.000Z' });

    const edited = await setFixMark(
      env.DB,
      item.id,
      'Photo is blurry\r\nand the date is wrong',
      ACTOR,
      new Date('2026-12-02T10:00:00Z'),
    );
    expect(edited).toEqual({
      note: 'Photo is blurry\nand the date is wrong',
      markedAt: '2026-12-01T10:00:00.000Z',
    });
    expect(await getFixMark(env.DB, item.id)).toEqual(edited);

    await clearFixMark(env.DB, item.id, ACTOR);
    expect(await getFixMark(env.DB, item.id)).toBeNull();
    // Clearing again is harmless and writes nothing.
    await clearFixMark(env.DB, item.id, ACTOR);

    const actions = await env.DB.prepare(
      "SELECT action, details FROM audit_log WHERE target_type = 'item' AND target_id = ? AND action LIKE 'item.fix%' ORDER BY id",
    )
      .bind(item.id)
      .all<{ action: string; details: string }>();
    expect(actions.results.map((r) => r.action)).toEqual([
      'item.fix_mark',
      'item.fix_note',
      'item.fix_clear',
    ]);
    // The note's text stays out of the audit log.
    for (const r of actions.results) expect(r.details).not.toContain('blurry');
  });

  it('allows an empty note, refuses a long one and an unknown item', async () => {
    const item = await createItem(env.DB, { title: uniq('Fix me') }, ACTOR);
    expect((await setFixMark(env.DB, item.id, '', ACTOR)).note).toBe('');
    expect(await rejects(setFixMark(env.DB, item.id, 'x'.repeat(501), ACTOR))).toBeTruthy();
    expect((await setFixMark(env.DB, item.id, 'é'.repeat(500), ACTOR)).note).toHaveLength(500);
    const err = await rejects(setFixMark(env.DB, '01ZZZZZZZZZZZZZZZZZZZZZZZZ', 'x', ACTOR));
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe('not_found');
    expect(await rejects(clearFixMark(env.DB, '01ZZZZZZZZZZZZZZZZZZZZZZZZ', ACTOR))).toBeInstanceOf(
      DomainError,
    );
  });

  it('stays with an item in the trash and goes when it is purged', async () => {
    const item = await createItem(env.DB, { title: uniq('Trash me') }, ACTOR);
    await setFixMark(env.DB, item.id, 'gone soon', ACTOR);
    await trashItem(env.DB, item.id, ACTOR);
    expect(await getFixMark(env.DB, item.id)).not.toBeNull();
    await restoreItem(env.DB, item.id, ACTOR);
    expect(await getFixMark(env.DB, item.id)).not.toBeNull();
    await trashItem(env.DB, item.id, ACTOR);
    await purgeItemNow(env.DB, env, item.id, ACTOR);
    expect(await count('item_fix_marks', 'item_id = ?', item.id)).toBe(0);
  });

  it('reads the marks of many items at once (past D1’s parameter limit)', async () => {
    const first = await createItem(env.DB, { title: uniq('Many') }, ACTOR);
    const middle = await createItem(env.DB, { title: uniq('Many') }, ACTOR);
    const last = await createItem(env.DB, { title: uniq('Many') }, ACTOR);
    await setFixMark(env.DB, middle.id, 'the middle one', ACTOR);
    const fake = Array.from({ length: 120 }, (_, i) => `01FAKE${String(i).padStart(20, '0')}`);
    const marks = await fixMarksFor(env.DB, [...fake, first.id, middle.id, last.id]);
    expect([...marks.keys()]).toEqual([middle.id]);
    expect(marks.get(middle.id)?.note).toBe('the middle one');
  });

  it('is in the database export (backups and the archive)', async () => {
    const item = await createItem(env.DB, { title: uniq('Exported') }, ACTOR);
    await setFixMark(env.DB, item.id, 'in the backup', ACTOR);
    const data = await exportDatabase(env.DB);
    const table = data.tables['item_fix_marks'];
    expect(table?.columns).toEqual(['item_id', 'note', 'marked_at']);
    expect(table?.rows.some((r) => r[0] === item.id && r[1] === 'in the backup')).toBe(true);
  });
});

describe('the item list: new filters and sort', () => {
  it('"Needs fixing" finds marked items, trash only in the trash view', async () => {
    const a = await createItem(env.DB, { title: uniq('Marked') }, ACTOR);
    const b = await createItem(env.DB, { title: uniq('Unmarked') }, ACTOR);
    const c = await createItem(env.DB, { title: uniq('Marked, trashed') }, ACTOR);
    await setFixMark(env.DB, a.id, 'x', ACTOR);
    await setFixMark(env.DB, c.id, 'y', ACTOR);
    await trashItem(env.DB, c.id, ACTOR);
    const found = await ids(list('fix=1'));
    expect(found).toContain(a.id);
    expect(found).not.toContain(b.id);
    expect(found).not.toContain(c.id);
    expect(await ids(list('fix=1&view=trash'))).toContain(c.id);
    expect(adminListHref(list('fix=1&missing=tags'))).toBe('/items?missing=tags&fix=1');
  });

  it('Missing → Tags: no live tag (a tag in the trash doesn’t count)', async () => {
    const none = await createItem(env.DB, { title: uniq('No tags') }, ACTOR);
    const tagged = await createItem(env.DB, { title: uniq('Tagged') }, ACTOR);
    const trashedOnly = await createItem(env.DB, { title: uniq('Trashed tag only') }, ACTOR);
    const tagName = uniq('Zqmissing');
    await setItemTags(env.DB, tagged.id, [uniq('Zqlive')], ACTOR);
    await setItemTags(env.DB, trashedOnly.id, [tagName], ACTOR);
    const tagId = await env.DB.prepare('SELECT id FROM tags WHERE name = ?')
      .bind(tagName)
      .first<string>('id');
    await trashTag(env.DB, String(tagId), ACTOR);
    const found = await ids(list('missing=tags'));
    expect(found).toContain(none.id);
    expect(found).toContain(trashedOnly.id);
    expect(found).not.toContain(tagged.id);
  });

  it('"filed directly here" leaves out the subcategories', async () => {
    const parent = (await createCategory(env.DB, { name: uniq('Direct parent') }, ACTOR)).id;
    const child = (
      await createCategory(env.DB, { name: uniq('Direct child'), parentId: parent }, ACTOR)
    ).id;
    const inParent = await createItem(env.DB, { title: uniq('In parent') }, ACTOR);
    const inChild = await createItem(env.DB, { title: uniq('In child') }, ACTOR);
    await setItemCategories(env.DB, inParent.id, [parent], ACTOR);
    await setItemCategories(env.DB, inChild.id, [child], ACTOR);
    expect(new Set(await ids(list(`cat=${parent}`)))).toEqual(new Set([inParent.id, inChild.id]));
    expect(await ids(list(`cat=${parent}&direct=1`))).toEqual([inParent.id]);
    // Without a category, "directly" means nothing and isn't kept in the address.
    expect(adminListHref(list('direct=1'))).toBe('/items');
  });

  it('"Per page" (D-208): 25, 50, 100 or 200, kept in the address, anything else ignored', async () => {
    expect(adminListPageSize(list(''))).toBe(ADMIN_LIST_PAGE);
    expect(adminListPageSize(list('size=25'))).toBe(25);
    expect(adminListPageSize(list('size=200'))).toBe(200);
    for (const odd of ['size=7', 'size=1000', 'size=abc', 'size=-25', 'size=25.5']) {
      expect(adminListPageSize(list(odd))).toBe(ADMIN_LIST_PAGE);
    }
    // Kept in every link (the editor's way back included), the default left out.
    expect(adminListHref(list('view=draft&size=25'), { page: 2 })).toBe(
      '/items?view=draft&page=2&size=25',
    );
    expect(adminListHref(list('size=50'), { size: ADMIN_LIST_PAGE })).toBe('/items');
    // The review scroll has its own page size: it doesn't carry the list's.
    expect(scrollHref(list('view=draft&size=25'))).not.toContain('size=');
    // The database query honours it.
    const cat = (await createCategory(env.DB, { name: uniq('Per page') }, ACTOR)).id;
    for (let i = 0; i < 3; i++) {
      const item = await createItem(env.DB, { title: uniq(`Per page ${i}`) }, ACTOR);
      await setItemCategories(env.DB, item.id, [cat], ACTOR);
    }
    const q = list(`cat=${cat}&size=25`);
    const { rows, total } = await searchAdminItems(env.DB, q, 2);
    expect(rows).toHaveLength(2);
    expect(total).toBe(3);
  });

  it('"newest" sorts by when it was posted, else when it was added', async () => {
    const cat = (await createCategory(env.DB, { name: uniq('Newest') }, ACTOR)).id;
    const old = await createItem(
      env.DB,
      { title: uniq('Posted long ago'), postedAt: '2015-01-01T00:00:00.000Z' },
      ACTOR,
    );
    const recent = await createItem(
      env.DB,
      { title: uniq('Posted recently'), postedAt: '2024-01-01T00:00:00.000Z' },
      ACTOR,
    );
    const handMade = await createItem(env.DB, { title: uniq('Never posted') }, ACTOR);
    for (const i of [old, recent, handMade]) await setItemCategories(env.DB, i.id, [cat], ACTOR);
    expect(await ids(list(`cat=${cat}&sort=newest`))).toEqual([handMade.id, recent.id, old.id]);
    expect(await ids(list(`cat=${cat}&sort=newest&dir=asc`))).toEqual([
      old.id,
      recent.id,
      handMade.id,
    ]);
  });
});

describe('the review scroll’s address', () => {
  it('starts at the drafts, newest first, and keeps any other choice', () => {
    const start = parseScrollQuery(new URLSearchParams(''));
    expect(start).toMatchObject({ view: 'draft', sort: 'newest', dir: 'desc', page: 1 });
    expect(scrollHref(start)).toBe('/review/scroll');
    expect(scrollHref(start, { page: 3 })).toBe('/review/scroll?page=3');

    const all = parseScrollQuery(new URLSearchParams('view=all&sort=updated&fix=1&missing=tags'));
    expect(all).toMatchObject({ view: 'all', sort: 'updated', fix: '1', missing: 'tags' });
    expect(scrollHref(all)).toBe('/review/scroll?view=all&missing=tags&fix=1&sort=updated');
    // The item list's own defaults are different: the same query, its own address.
    expect(adminListHref(all)).toBe('/items?missing=tags&fix=1');
    expect(parseAdminListQuery(new URLSearchParams(''))).toMatchObject({
      view: 'all',
      sort: 'updated',
    });
  });
});

describe('Browse', () => {
  it('counts each category with its subcategories, every status, each item once, no trash', async () => {
    const top = (await createCategory(env.DB, { name: uniq('Browse top') }, ACTOR)).id;
    const a = (await createCategory(env.DB, { name: uniq('Browse A'), parentId: top }, ACTOR)).id;
    const b = (await createCategory(env.DB, { name: uniq('Browse B'), parentId: top }, ACTOR)).id;
    const deep = (await createCategory(env.DB, { name: uniq('Browse deep'), parentId: a }, ACTOR))
      .id;

    const draft = await createItem(env.DB, { title: uniq('Draft') }, ACTOR);
    const priv = await createItem(env.DB, { title: uniq('Private') }, ACTOR);
    const wish = await createItem(env.DB, { title: uniq('Wish'), kind: 'wishlist' }, ACTOR);
    const both = await createItem(env.DB, { title: uniq('In two') }, ACTOR);
    const gone = await createItem(env.DB, { title: uniq('Trashed') }, ACTOR);
    await setItemCategories(env.DB, draft.id, [deep], ACTOR);
    await setItemCategories(env.DB, priv.id, [a], ACTOR);
    await setItemStatus(env.DB, priv.id, 'private', ACTOR);
    await setItemCategories(env.DB, wish.id, [b], ACTOR);
    await setItemCategories(env.DB, both.id, [a, deep, b], ACTOR);
    await setItemCategories(env.DB, gone.id, [a], ACTOR);
    await trashItem(env.DB, gone.id, ACTOR);
    await setFixMark(env.DB, draft.id, 'fix the deep one', ACTOR);
    await setFixMark(env.DB, gone.id, 'trashed marks are not counted', ACTOR);

    const tops = await browseTiles(env.DB, null);
    expect(tops.find((t) => t.id === top)).toMatchObject({ items: 4, needsFixing: 1, children: 2 });

    const kids = await browseTiles(env.DB, top);
    expect(kids.map((t) => t.id)).toEqual([a, b]);
    expect(kids[0]).toMatchObject({ items: 3, needsFixing: 1, children: 1 });
    expect(kids[1]).toMatchObject({ items: 2, needsFixing: 0, children: 0 });

    expect(await browseStatusCounts(env.DB, { categoryId: a, direct: false })).toEqual({
      all: 3,
      draft: 2,
      public: 0,
      private: 1,
      wishlist: 0,
      needsFixing: 1,
    });
    // Filed directly in A: the private item and the one in two places.
    expect(await browseStatusCounts(env.DB, { categoryId: a, direct: true })).toMatchObject({
      all: 2,
      draft: 1,
      private: 1,
      needsFixing: 0,
    });
    expect(await browseStatusCounts(env.DB, { categoryId: b, direct: false })).toMatchObject({
      all: 2,
      wishlist: 1,
    });

    expect(await categoryTrail(env.DB, deep)).toEqual([
      { id: top, name: expect.stringMatching(/^Browse top/i) },
      { id: a, name: expect.stringMatching(/^Browse A/i) },
      { id: deep, name: expect.stringMatching(/^Browse deep/i) },
    ]);
    expect(await categoryTrail(env.DB, '01ZZZZZZZZZZZZZZZZZZZZZZZZ')).toBeNull();
    const names = await categoryNamesForItems(env.DB, [both.id]);
    expect(names.get(both.id)).toHaveLength(3);
  });

  it('a category’s cover: the chosen one, else its newest item’s photo', async () => {
    const cat = (await createCategory(env.DB, { name: uniq('Covers') }, ACTOR)).id;
    const older = await createItem(
      env.DB,
      { title: uniq('Older'), postedAt: '2016-01-01T00:00:00.000Z' },
      ACTOR,
    );
    const newer = await createItem(
      env.DB,
      { title: uniq('Newer'), postedAt: '2020-01-01T00:00:00.000Z' },
      ACTOR,
    );
    const noPhoto = await createItem(
      env.DB,
      { title: uniq('Newest, no photo'), postedAt: '2025-01-01T00:00:00.000Z' },
      ACTOR,
    );
    for (const i of [older, newer, noPhoto]) await setItemCategories(env.DB, i.id, [cat], ACTOR);
    const olderKey = await photo(older.id);
    const newerKey = await photo(newer.id);
    const tile = async () => (await browseTiles(env.DB, null)).find((t) => t.id === cat);
    expect((await tile())?.thumbKey).toBe(newerKey);

    await env.DB.prepare(
      'UPDATE categories SET cover_media_id = (SELECT id FROM media WHERE item_id = ? AND is_cover = 1) WHERE id = ?',
    )
      .bind(older.id, cat)
      .run();
    expect((await tile())?.thumbKey).toBe(olderKey);
    // A chosen cover on an item in the trash isn't shown.
    await trashItem(env.DB, older.id, ACTOR);
    expect((await tile())?.thumbKey).toBe(newerKey);
  });

  it('the Uncategorized door counts items in no category, trash left out', async () => {
    const before = await uncategorizedTile(env.DB);
    const loose = await createItem(env.DB, { title: uniq('Loose') }, ACTOR);
    const filed = await createItem(env.DB, { title: uniq('Filed') }, ACTOR);
    const cat = (await createCategory(env.DB, { name: uniq('Somewhere') }, ACTOR)).id;
    await setItemCategories(env.DB, filed.id, [cat], ACTOR);
    const trashed = await createItem(env.DB, { title: uniq('Loose, trashed') }, ACTOR);
    await trashItem(env.DB, trashed.id, ACTOR);
    await setFixMark(env.DB, loose.id, '', ACTOR);
    const after = await uncategorizedTile(env.DB);
    expect(after.id).toBeNull();
    expect(after.items).toBe(before.items + 1);
    expect(after.needsFixing).toBe(before.needsFixing + 1);
    expect(await browseStatusCounts(env.DB, 'uncategorized')).toMatchObject({
      all: after.items,
    });
    // The grid is the item list's own "Missing → A category".
    const found = await ids(list('missing=category'));
    expect(found).toContain(loose.id);
    expect(found).not.toContain(filed.id);
  });

  it('reads Browse addresses: "uncategorized" or a category ID, nothing else', () => {
    expect(parseBrowseTarget('uncategorized')).toBe('uncategorized');
    expect(parseBrowseTarget('01HZZZZZZZZZZZZZZZZZZZZZZZ')).toEqual({
      categoryId: '01HZZZZZZZZZZZZZZZZZZZZZZZ',
    });
    for (const bad of ['meteorites', '01hzzzzzzzzzzzzzzzzzzzzzzz', '', '../items']) {
      expect(parseBrowseTarget(bad)).toBeNull();
    }
  });

  it('gives the scroll every size of each cover, smallest first', async () => {
    const item = await createItem(env.DB, { title: uniq('Big photo') }, ACTOR);
    const mediaId = await insertMedia(item.id);
    await env.DB.prepare("UPDATE media SET alt_text = 'A shiny rock' WHERE id = ?")
      .bind(mediaId)
      .run();
    for (const w of [1600, 400, 800]) {
      await env.DB.prepare(
        `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
         VALUES (?, ?, 'image', ?, ?, 'image/webp', 1)`,
      )
        .bind(randomKey(), mediaId, w, w)
        .run();
    }
    const img = (await coverImages(env.DB, [item.id])).get(item.id);
    expect(img?.alt).toBe('A shiny rock');
    expect(img?.sizes.map((s) => s.width)).toEqual([400, 800, 1600]);
  });
});

describe('the dashboard', () => {
  it('counts the items that need fixing, trash left out', async () => {
    const before = (await collectionSummary(env.DB)).needsFixing;
    const a = await createItem(env.DB, { title: uniq('Dash fix') }, ACTOR);
    const b = await createItem(env.DB, { title: uniq('Dash fix trashed') }, ACTOR);
    await setFixMark(env.DB, a.id, 'x', ACTOR);
    await setFixMark(env.DB, b.id, 'y', ACTOR);
    await trashItem(env.DB, b.id, ACTOR);
    expect((await collectionSummary(env.DB)).needsFixing).toBe(before + 1);
  });
});

describe('the editor’s way back', () => {
  it('accepts Browse, the review scroll and the item list on this site', () => {
    expect(safeReturnPath('/browse')).toEqual({ href: '/browse', label: 'Back to browse' });
    expect(
      safeReturnPath('/browse/01HZZZZZZZZZZZZZZZZZZZZZZZ?view=draft&page=2#item-01ABC'),
    ).toEqual({
      href: '/browse/01HZZZZZZZZZZZZZZZZZZZZZZZ?view=draft&page=2#item-01ABC',
      label: 'Back to browse',
    });
    expect(safeReturnPath('/review/scroll?page=3#item-X')?.label).toBe('Back to the review scroll');
    expect(safeReturnPath('/review?filter=flagged&after=01ABC')).toEqual({
      href: '/review?filter=flagged&after=01ABC',
      label: 'Back to the review queue',
    });
    expect(safeReturnPath('/items?fix=1')).toEqual({
      href: '/items?fix=1',
      label: 'Back to the item list',
    });
  });

  it('refuses everything else: other sites, other pages, tricks', () => {
    for (const bad of [
      null,
      undefined,
      '',
      'https://evil.example/browse',
      '//evil.example/browse',
      '/\\evil.example/browse',
      '\\\\evil.example',
      'javascript:alert(1)',
      'browse',
      '/browsers',
      '/reviews',
      '/review/hashtags',
      '/review/scroll/extra',
      '/items/01HZZZZZZZZZZZZZZZZZZZZZZZ',
      '/api/items',
      '/browse/../api/items',
      '/browse/%2e%2e/api',
      '/\t/evil.example',
      '/browse\n//evil.example',
      `/browse?${'x'.repeat(1000)}`,
    ]) {
      expect(safeReturnPath(bad), String(bad)).toBeNull();
    }
    // A fragment that isn't a plain anchor is dropped, the rest kept.
    expect(safeReturnPath('/browse#"><script>')?.href).toBe('/browse');
  });
});

describe('where the editor goes after Publish, Make private or Back to draft (Train 12)', () => {
  const ITEM = '01HZZZZZZZZZZZZZZZZZZZZ1TE';

  it('back to the Drafts view the owner came from, with the confirmation', () => {
    const drafts = adminListHref(list('view=draft'));
    expect(drafts).toBe('/items?view=draft');
    expect(returnAfterChange(drafts, ITEM)).toBe(`/items?view=draft&changed=${ITEM}`);
  });

  it('back to the same filtered, searched, sorted page of the list', () => {
    const cat = '01HZZZZZZZZZZZZZZZZZZZZCAT';
    const from = adminListHref(list(`view=draft&q=iron&cat=${cat}&missing=tags&sort=title&page=3`));
    const back = new URL(returnAfterChange(from, ITEM), 'https://admin.invalid');
    expect(back.pathname).toBe('/items');
    // The same list: re-reading the address gives the same filters and page.
    expect(parseAdminListQuery(back.searchParams)).toEqual(list(new URL(from, back).search));
    expect(back.searchParams.get('changed')).toBe(ITEM);
    expect(back.searchParams.get('page')).toBe('3');
  });

  it('keeps Browse’s and the scroll’s place (the anchor stays last)', () => {
    expect(returnAfterChange('/review/scroll?page=2#item-01ABC', ITEM)).toBe(
      `/review/scroll?page=2&changed=${ITEM}#item-01ABC`,
    );
    expect(returnAfterChange('/review', ITEM)).toBe(`/review?changed=${ITEM}`);
  });

  it('falls back to the item list for a missing or tampered address', () => {
    for (const bad of [
      null,
      undefined,
      '',
      'https://evil.example/items',
      '//evil.example/items',
      '/\\evil.example/items',
      'javascript:alert(1)',
      '/api/items/01HZZZZZZZZZZZZZZZZZZZZ1TE/status',
      '/items/../api/items',
      '/items\n//evil.example',
      '/itemsx',
    ]) {
      expect(returnAfterChange(bad, ITEM), String(bad)).toBe(`/items?changed=${ITEM}`);
    }
  });

  it('leaves no {id} placeholder for the editor’s script to fill in', () => {
    const out = returnAfterChange('/items?q={slug}{id}', ITEM);
    expect(out).not.toMatch(/[{}]/);
    expect(new URL(out, 'https://admin.invalid').searchParams.get('q')).toBe('{slug}{id}');
  });
});

describe('the confirmation after a status change (Train 12)', () => {
  const ORIGIN = 'https://gallery.example';

  it('says what the item is now: published (with its public page), private or a draft', async () => {
    const cat = (await createCategory(env.DB, { name: uniq('Changed') }, ACTOR)).id;
    const item = await createItem(env.DB, { title: uniq('Pallasite') }, ACTOR);
    await setItemCategories(env.DB, item.id, [cat], ACTOR);
    await photo(item.id);

    expect(await changedNote(env.DB, item.id, ORIGIN)).toEqual({
      title: item.title,
      status: 'draft',
      url: null,
      queuePlace: null,
    });
    // Approved for the posting queue (D-222): still a draft, with its place.
    await approveOne(env.DB, item.id, ACTOR);
    expect(await changedNote(env.DB, item.id, ORIGIN)).toMatchObject({
      status: 'draft',
      url: null,
      queuePlace: 1,
    });
    const published = await setItemStatus(env.DB, item.id, 'public', ACTOR);
    expect(await changedNote(env.DB, item.id, ORIGIN)).toEqual({
      title: item.title,
      status: 'public',
      url: `${ORIGIN}/item/${published.slug}`,
      queuePlace: null,
    });
    await setItemStatus(env.DB, item.id, 'private', ACTOR);
    expect((await changedNote(env.DB, item.id, ORIGIN))?.status).toBe('private');
    expect((await changedNote(env.DB, item.id, ORIGIN))?.url).toBeNull();
  });

  it('shows nothing for the trash, the wishlist, unknown items or junk', async () => {
    const trashed = await createItem(env.DB, { title: uniq('Binned') }, ACTOR);
    await trashItem(env.DB, trashed.id, ACTOR);
    const wish = await createItem(env.DB, { title: uniq('Wanted'), kind: 'wishlist' }, ACTOR);
    for (const raw of [
      trashed.id,
      wish.id,
      '01HZZZZZZZZZZZZZZZZZZZZZZZ',
      null,
      '',
      "x' OR 1=1 --",
      '<script>',
    ]) {
      expect(await changedNote(env.DB, raw, ORIGIN), String(raw)).toBeNull();
    }
  });
});
