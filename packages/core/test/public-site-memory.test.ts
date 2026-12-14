/**
 * Site-wide public data in isolate memory under the change counter (Train 8
 * lane B, interface I-1; site-memory.ts) and the pages that must work without
 * the database (the busy page, the not-found page; I-2).
 *
 * The INV-1 rule tested here: a kept copy is reused only while the counter
 * value seen before its read is still the isolate's last confirmed value AND
 * that confirmation is under 60 s old. Otherwise every call reads, and a
 * failed read fails (the busy page); no older copy is ever used instead.
 * A fake counter and clock stand in for lane A's pipeline.
 */
import { env } from 'cloudflare:workers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import { createItem, setItemCategories, setItemStatus, trashItem } from '../src/admin/items.ts';
import { beginUpload, finalizeUpload, storeUploadPart } from '../src/admin/media.ts';
import type { PlannedPart } from '../src/media/index.ts';
import {
  listPublicCategories,
  listPublicFilterFields,
  listPublicTags,
} from '../src/public/index.ts';
import { PUBLIC_VERSION_STALE_MS } from '../src/public/public-version.ts';
import {
  forgetSiteMemoryForTests,
  knownPublicItemSlugs,
  loadPublicItemSlugs,
  remembered,
  rememberedOnly,
  useVersionSourceForTests,
} from '../src/public/site-memory.ts';
import {
  DEFAULT_SITE_NAME,
  siteInfo,
  siteInfoForNotFound,
  siteInfoWithoutDatabase,
} from '../../../apps/public/src/lib/site.ts';
import {
  BUSY_HEADING,
  BUSY_MESSAGE,
  BUSY_TITLE,
  failureKind,
} from '../../../apps/public/src/lib/busy.ts';
import { ACTOR } from './db-helpers.ts';
import { makeJpeg, makeWebp } from './image-fixtures.ts';

let n = 0;
const uid = () => `${Date.now().toString(36)}${(n++).toString(36)}`;

/** A fake change counter and clock: what lane A's pipeline would have confirmed. */
const clock = { version: '1', confirmedAt: 1_000_000, now: 1_000_000, on: true };
function useFakeCounter() {
  Object.assign(clock, { version: '1', confirmedAt: 1_000_000, now: 1_000_000, on: true });
  useVersionSourceForTests({
    known: () => (clock.on ? { value: clock.version, confirmedAt: clock.confirmedAt } : null),
    now: () => clock.now,
  });
}
/** The database changed something public: the counter moves and is confirmed. */
function bump() {
  clock.version = String(Number(clock.version) + 1);
  clock.confirmedAt = clock.now;
}

/** A read that counts its calls and can be made to fail. */
function countedRead<T>(value: () => T) {
  const state = { calls: 0, fail: false };
  const read = async () => {
    state.calls++;
    if (state.fail) throw new Error('D1_ERROR: D1 DB is overloaded. Requests queued for too long.');
    return value();
  };
  return { read, state };
}

const overloaded = new Error('D1_ERROR: D1 DB is overloaded. Too many requests queued.');

/** A D1 binding whose every query fails as an overloaded database does. */
const throwingDb = new Proxy({} as D1Database, {
  get() {
    return () => {
      throw overloaded;
    };
  },
});

/** Runs `fn` with the app's `env.DB` replaced by a database that always fails. */
async function withBrokenDatabase<T>(fn: () => Promise<T>): Promise<T> {
  const real = env.DB;
  Object.defineProperty(env, 'DB', { value: throwingDb, configurable: true, writable: true });
  try {
    return await fn();
  } finally {
    Object.defineProperty(env, 'DB', { value: real, configurable: true, writable: true });
  }
}

beforeEach(() => forgetSiteMemoryForTests());
afterEach(() => {
  useVersionSourceForTests(null);
  forgetSiteMemoryForTests();
});

describe('memory under the change counter (I-1 rule)', () => {
  it('without a confirmed counter, nothing is kept: every call reads', async () => {
    // The real source: lane A's counter, never confirmed in a unit test.
    const { read, state } = countedRead(() => ['a']);
    await remembered('tags', env.DB, read);
    await remembered('tags', env.DB, read);
    expect(state.calls).toBe(2);
    expect(rememberedOnly('tags')).toBeUndefined();
  });

  it('reuses a copy while the counter is unchanged and freshly confirmed', async () => {
    useFakeCounter();
    const { read, state } = countedRead(() => ['a']);
    expect(await remembered('tags', env.DB, read)).toEqual(['a']);
    clock.now += 30_000;
    expect(await remembered('tags', env.DB, read)).toEqual(['a']);
    expect(rememberedOnly('tags')).toEqual(['a']);
    expect(state.calls).toBe(1);
  });

  it('a counter change makes the old copy unreachable at once', async () => {
    useFakeCounter();
    let value = 'before';
    const { read, state } = countedRead(() => value);
    expect(await remembered('settings', env.DB, read)).toBe('before');
    value = 'after';
    bump();
    expect(rememberedOnly('settings')).toBeUndefined();
    expect(await remembered('settings', env.DB, read)).toBe('after');
    expect(state.calls).toBe(2);
  });

  it('a stamp 60 s old or more serves nothing from memory and keeps nothing', async () => {
    useFakeCounter();
    let value = 'kept';
    const { read, state } = countedRead(() => value);
    await remembered('categories', env.DB, read);
    clock.now = clock.confirmedAt + PUBLIC_VERSION_STALE_MS - 1;
    expect(rememberedOnly('categories')).toBe('kept');
    clock.now = clock.confirmedAt + PUBLIC_VERSION_STALE_MS;
    expect(rememberedOnly('categories')).toBeUndefined();
    value = 'fresh';
    expect(await remembered('categories', env.DB, read)).toBe('fresh');
    expect(await remembered('categories', env.DB, read)).toBe('fresh');
    expect(state.calls).toBe(3);
    // A stamp from well in the future is no better than a stale one.
    clock.now = clock.confirmedAt - 10_000;
    expect(rememberedOnly('categories')).toBeUndefined();
  });

  it('a failed read fails: no older copy is used in its place', async () => {
    useFakeCounter();
    const { read, state } = countedRead(() => 'old');
    await remembered('filter-fields', env.DB, read);
    bump();
    state.fail = true;
    await expect(remembered('filter-fields', env.DB, read)).rejects.toThrow(/overloaded/);
    clock.now = clock.confirmedAt + PUBLIC_VERSION_STALE_MS;
    await expect(remembered('filter-fields', env.DB, read)).rejects.toThrow(/overloaded/);
    expect(rememberedOnly('filter-fields')).toBeUndefined();
  });

  it('a copy is kept under the value seen before its read, never a later one', async () => {
    useFakeCounter();
    const read = async () => {
      bump(); // the database changed while this read was running
      return 'possibly old';
    };
    expect(await remembered('site-license', env.DB, read)).toBe('possibly old');
    expect(rememberedOnly('site-license')).toBeUndefined();
  });

  it('kept copies are frozen, so no request can change what the next one sees', async () => {
    useFakeCounter();
    const list = await remembered('categories', env.DB, async () => [{ slug: 'a', name: 'A' }]);
    expect(Object.isFrozen(list)).toBe(true);
    expect(Object.isFrozen(list[0])).toBe(true);
    expect(() => (list as Array<{ slug: string }>).push({ slug: 'b' })).toThrow(TypeError);
  });
});

async function addPhoto(itemId: string): Promise<void> {
  const { uploadId, parts } = await beginUpload(env.DB, itemId, { width: 1000, height: 800 });
  for (const p of parts as PlannedPart[]) {
    const bytes = p.format === 'image/jpeg' ? makeJpeg(p) : makeWebp(p);
    await storeUploadPart(env.DB, env, uploadId, p.name, bytes, 'Insignificant Nobody');
  }
  await finalizeUpload(env.DB, env, uploadId, '', ACTOR);
}

async function publicItem(title: string, categoryId: string) {
  const row = await createItem(env.DB, { title, description: '' }, ACTOR);
  await addPhoto(row.id);
  await setItemCategories(env.DB, row.id, [categoryId], ACTOR);
  await setItemStatus(env.DB, row.id, 'public', ACTOR);
  return row;
}

describe('site-wide lists from the real catalog', () => {
  it('the category list follows the counter: a hidden item drops out once it moves', async () => {
    useFakeCounter();
    const cat = await createCategory(
      env.DB,
      { name: 'Memory cat', slug: `memory-cat-${uid()}`, parentId: null },
      ACTOR,
    );
    const it = await publicItem('Memory item', cat.id);
    const slugs = async () => (await listPublicCategories(env.DB)).map((c) => c.slug);
    expect(await slugs()).toContain(cat.slug);
    expect(Object.isFrozen(await listPublicCategories(env.DB))).toBe(true);

    await setItemStatus(env.DB, it.id, 'private', ACTOR);
    bump(); // lane A's trigger moves the counter; the pipeline confirms it
    expect(await slugs()).not.toContain(cat.slug);

    // Without memory (no counter), the list is always read afresh.
    clock.on = false;
    await setItemStatus(env.DB, it.id, 'public', ACTOR);
    expect(await slugs()).toContain(cat.slug);
    await trashItem(env.DB, it.id, ACTOR);
    expect(await slugs()).not.toContain(cat.slug);
  });

  it('tags and filter fields are kept and re-read the same way', async () => {
    useFakeCounter();
    const tags = await listPublicTags(env.DB);
    const fields = await listPublicFilterFields(env.DB);
    expect(await listPublicTags(env.DB)).toBe(tags);
    expect(await listPublicFilterFields(env.DB)).toBe(fields);
    bump();
    expect(await listPublicTags(env.DB)).not.toBe(tags);
    expect(await listPublicFilterFields(env.DB)).not.toBe(fields);
  });

  it('a broken database with a usable copy still answers from memory', async () => {
    useFakeCounter();
    const before = await listPublicCategories(env.DB);
    expect(await listPublicCategories(throwingDb)).toBe(before);
    bump();
    await expect(listPublicCategories(throwingDb)).rejects.toThrow(/overloaded/);
  });
});

describe('public item addresses in memory (PUB-15 without database work)', () => {
  it('holds only public items, and only while memory may be used', async () => {
    const cat = await createCategory(
      env.DB,
      { name: 'Slug cat', slug: `slug-cat-${uid()}`, parentId: null },
      ACTOR,
    );
    const shown = await publicItem('Shown', cat.id);
    const hidden = await publicItem('Hidden', cat.id);
    await setItemStatus(env.DB, hidden.id, 'private', ACTOR);
    const draft = await createItem(env.DB, { title: 'Draft', description: '' }, ACTOR);
    const trashed = await publicItem('Trashed', cat.id);
    await trashItem(env.DB, trashed.id, ACTOR);

    // No counter: no set and no read.
    expect(knownPublicItemSlugs()).toBeNull();
    expect(await loadPublicItemSlugs(throwingDb)).toBeNull();

    useFakeCounter();
    expect(knownPublicItemSlugs()).toBeNull();
    const set = await loadPublicItemSlugs(env.DB);
    expect(knownPublicItemSlugs()).toBe(set);
    expect(set?.has(shown.slug)).toBe(true);
    for (const slug of [hidden.slug, draft.slug, trashed.slug]) expect(set?.has(slug)).toBe(false);

    await setItemStatus(env.DB, hidden.id, 'public', ACTOR);
    bump();
    expect(knownPublicItemSlugs()).toBeNull();
    expect((await loadPublicItemSlugs(env.DB))?.has(hidden.slug)).toBe(true);
    clock.now += PUBLIC_VERSION_STALE_MS;
    expect(knownPublicItemSlugs()).toBeNull();
  });
});

describe('pages that need no database (I-2)', () => {
  async function setName(name: string | null) {
    if (name === null) {
      await env.DB.prepare("DELETE FROM settings WHERE key = 'site_name'").run();
      return;
    }
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('site_name', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    )
      .bind(name, new Date().toISOString())
      .run();
  }
  afterEach(() => setName(null));

  it('the busy page never reads: the kept settings, else the defaults', async () => {
    await setName('Kept Gallery');
    await withBrokenDatabase(async () => {
      expect(siteInfoWithoutDatabase().name).toBe(DEFAULT_SITE_NAME);
    });
    useFakeCounter();
    expect((await siteInfo({})).name).toBe('Kept Gallery');
    await withBrokenDatabase(async () => {
      expect(siteInfoWithoutDatabase().name).toBe('Kept Gallery');
      // Pages share the kept copy too, with no read.
      expect((await siteInfo({})).name).toBe('Kept Gallery');
      clock.now += PUBLIC_VERSION_STALE_MS;
      expect(siteInfoWithoutDatabase().name).toBe(DEFAULT_SITE_NAME);
    });
  });

  it('the not-found page never fails; other pages fail when the database does', async () => {
    await setName('Read Gallery');
    expect((await siteInfoForNotFound({})).name).toBe('Read Gallery');
    await withBrokenDatabase(async () => {
      expect((await siteInfoForNotFound({})).name).toBe(DEFAULT_SITE_NAME);
      await expect(siteInfo({})).rejects.toThrow(/overloaded/);
    });
  });

  it('a settings change shows once the counter moves', async () => {
    useFakeCounter();
    await setName('First');
    expect((await siteInfo({})).name).toBe('First');
    await setName('Second');
    bump();
    expect((await siteInfo({})).name).toBe('Second');
  });

  it('the busy page says only that the site is busy: no limits, no durations (D-103)', () => {
    const words = [BUSY_TITLE, BUSY_HEADING, BUSY_MESSAGE].join(' ');
    expect(BUSY_MESSAGE).toBe(
      'The site is very busy right now. Please try again in a little while.',
    );
    expect(words).not.toMatch(
      /limit|rate|quota|throttl|block|second|minute|hour|day|until|wait|\d/i,
    );
  });

  it("names the kind of failure for the log, never the error's text", () => {
    expect(failureKind(overloaded)).toBe('d1_overloaded');
    expect(
      failureKind(new Error('D1_ERROR: Too many resources consumed within a 10 second window')),
    ).toBe('d1_overloaded');
    expect(failureKind(new Error('D1_ERROR: no such table: x'))).toBe('d1');
    expect(failureKind(new TypeError('x is undefined'))).toBe('other');
    expect(failureKind('a string')).toBe('other');
  });
});
