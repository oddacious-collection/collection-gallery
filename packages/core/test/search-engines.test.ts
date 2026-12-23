/**
 * When public pages last changed (the sitemap's dates, D-219) and telling
 * search engines (IndexNow, D-220): only what a visitor can see moves a date,
 * only addresses of items that are or were public are ever sent, and only
 * from production.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DomainError } from '../src/admin/domain-error.ts';
import { createItem, setItemCategories, setItemStatus, updateItem } from '../src/admin/items.ts';
import {
  INDEXNOW_ENDPOINT,
  recordPublicChanges,
  searchEngineStatus,
  searchEnginesHourly,
  tellAboutEveryPage,
  tellSearchEngines,
  type IndexNowConfig,
} from '../src/admin/search-engines.ts';
import type { ItemUpdateInput } from '../src/admin/validation.ts';
import { INDEXNOW_KEY } from '../src/indexnow-key.ts';
import { listSitemap, sitemapPaths } from '../src/public/catalog.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';

const LIVE: IndexNowConfig = {
  ENVIRONMENT: 'production',
  PUBLIC_ORIGIN: 'https://gallery.example',
};
const T1 = new Date('2027-01-01T10:47:00.000Z');
const T2 = new Date('2027-01-01T11:47:00.000Z');
const T3 = new Date('2027-01-01T12:47:00.000Z');

let n = 0;
let home = '';
async function item(status: 'draft' | 'public' | 'private', title = `Thing ${++n}`) {
  const it = await createItem(env.DB, { title }, ACTOR);
  // What publishing asks for: a category and a photo.
  await setItemCategories(env.DB, it.id, [home], ACTOR);
  await insertMedia(it.id);
  if (status !== 'draft') await setItemStatus(env.DB, it.id, status, ACTOR);
  return { id: it.id, slug: it.slug, path: `/item/${it.slug}` };
}
const edit = (id: string, patch: ItemUpdateInput) => updateItem(env.DB, id, patch, ACTOR);
const look = (now: Date, tell = true) => recordPublicChanges(env.DB, { tell, now });
const dates = async () =>
  new Map(sitemapPaths(await listSitemap(env.DB)).map((p) => [p.path, p.changedAt]));
const waiting = async () =>
  (
    await env.DB.prepare('SELECT path FROM public_pages WHERE pending = 1 ORDER BY path').all<{
      path: string;
    }>()
  ).results.map((r) => r.path);

/** A stand-in for IndexNow; nothing in these tests reaches the network. */
function engine(status = 200) {
  const sent: Array<{ url: string; init: RequestInit; body: Record<string, unknown> }> = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    sent.push({ url, init, body: JSON.parse(String(init.body)) as Record<string, unknown> });
    return new Response(null, { status });
  });
  return { sent, fetch, urls: () => sent.flatMap((s) => s.body['urlList'] as string[]) };
}

beforeEach(async () => {
  home ||= await insertCategory('Things', `things-${Date.now()}`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM items'),
    env.DB.prepare('DELETE FROM public_pages'),
    env.DB.prepare('DELETE FROM search_engine_state'),
    env.DB.prepare("DELETE FROM audit_log WHERE action = 'search_engines.all'"),
  ]);
});

describe('when a public page last changed (D-219)', () => {
  it('the first look gives no dates and tells nobody', async () => {
    const it1 = await item('public');
    expect(await look(T1)).toEqual({ looked: true, changed: 0, gone: 0 });
    const d = await dates();
    expect(d.has(it1.path)).toBe(true);
    expect([...d.values()].every((v) => v === null)).toBe(true);
    expect(await waiting()).toEqual([]);
  });

  it('reads almost nothing when nothing public changed', async () => {
    await item('public');
    await look(T1);
    const batch = vi.fn(env.DB.batch.bind(env.DB));
    const prepare = vi.fn(env.DB.prepare.bind(env.DB));
    const db = { batch, prepare } as unknown as D1Database;
    expect(await recordPublicChanges(db, { tell: true, now: T2 })).toEqual({
      looked: false,
      changed: 0,
      gone: 0,
    });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(batch).toHaveBeenCalledTimes(1);
  });

  it('a visible edit dates that item’s page, and not its neighbour’s', async () => {
    const a = await item('public');
    const b = await item('public');
    await look(T1);
    await edit(a.id, { description: 'A new caption.' });
    await look(T2);
    const d = await dates();
    expect(d.get(a.path)).toBe(T2.toISOString());
    expect(d.get(b.path)).toBeNull();
    // Home shows the titles and which items there are, neither of which changed.
    expect(d.get('/')).toBeNull();
    expect(await waiting()).toEqual([a.path]);
  });

  it('an admin-only edit moves no date and tells nobody, though the change counter moved', async () => {
    const a = await item('public');
    await look(T1);
    await edit(a.id, { purchasePriceCents: 12300, purchaseDate: '2020-02-02' });
    // Whatever moved the counter, the page is compared, and is the same.
    await env.DB.prepare('UPDATE public_version SET version = version + 1').run();
    expect(await look(T2)).toEqual({ looked: true, changed: 0, gone: 0 });
    expect((await dates()).get(a.path)).toBeNull();
    expect(await waiting()).toEqual([]);
  });

  it('an edit undone before the next look is no change', async () => {
    const a = await item('public', 'As it was');
    await look(T1);
    await edit(a.id, { title: 'Something else' });
    await edit(a.id, { title: 'As it was' });
    expect(await look(T2)).toMatchObject({ looked: true, changed: 0 });
  });

  it('a photo added, a new item and a category’s list each date their own page', async () => {
    const slug = `dated-${Date.now()}`;
    const cat = await insertCategory('Dated', slug);
    const a = await item('public');
    await setItemCategories(env.DB, a.id, [cat], ACTOR);
    await look(T1);
    const media = await insertMedia(a.id, 1);
    await env.DB.prepare(
      `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
       VALUES (?, ?, 'image', 800, 600, 'image/webp', 1)`,
    )
      .bind(`k${Date.now()}`.padEnd(26, '0'), media)
      .run();
    await look(T2);
    let d = await dates();
    expect(d.get(a.path)).toBe(T2.toISOString());
    expect(d.get(`/category/${slug}`)).toBeNull();

    const b = await item('public');
    await setItemCategories(env.DB, b.id, [cat], ACTOR);
    await look(T3);
    d = await dates();
    expect(d.get(b.path)).toBe(T3.toISOString());
    expect(d.get(`/category/${slug}`)).toBe(T3.toISOString());
    expect(d.get('/')).toBe(T3.toISOString());
    expect(d.get('/collections')).toBe(T3.toISOString());
    expect(d.get(a.path)).toBe(T2.toISOString());
    // Items only: lists are never sent.
    expect((await waiting()).every((p) => p.startsWith('/item/'))).toBe(true);
  });

  it('nothing hidden gets a row, and a hidden item’s date never reaches the sitemap', async () => {
    const pub = await item('public');
    const hidden = [await item('draft'), await item('private')];
    await look(T1);
    await edit(pub.id, { description: 'Now dated.' });
    for (const h of hidden) await edit(h.id, { description: 'Hidden words.' });
    await look(T2);
    const { results } = await env.DB.prepare('SELECT path FROM public_pages').all<{
      path: string;
    }>();
    for (const h of hidden) expect(results.map((r) => r.path)).not.toContain(h.path);

    // Hidden now: its row (with a date) still waits, but isn't listed.
    await setItemStatus(env.DB, pub.id, 'private', ACTOR);
    expect(JSON.stringify(await listSitemap(env.DB))).not.toContain(pub.slug);
    expect((await dates()).has(pub.path)).toBe(false);
  });

  it('a new way of comparing gives no new dates', async () => {
    const a = await item('public');
    await look(T1);
    await env.DB.prepare("UPDATE public_pages SET fingerprint = '0:old'").run();
    await env.DB.prepare('UPDATE public_version SET version = version + 1').run();
    expect(await look(T2)).toMatchObject({ looked: true, changed: 0 });
    expect((await dates()).get(a.path)).toBeNull();
    const row = await env.DB.prepare('SELECT fingerprint AS f FROM public_pages WHERE path = ?')
      .bind(a.path)
      .first<{ f: string }>();
    expect(row?.f).toMatch(/^1:/);
  });

  it('off production, a page that is gone leaves no row', async () => {
    const a = await item('public');
    await look(T1, false);
    await setItemStatus(env.DB, a.id, 'private', ACTOR);
    expect(await look(T2, false)).toMatchObject({ gone: 2 }); // and its category's page
    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM public_pages WHERE path = ?')
        .bind(a.path)
        .first('n'),
    ).toBe(0);
  });
});

describe('telling search engines (IndexNow, D-220)', () => {
  it('one request with the waiting addresses only, then nothing waits', async () => {
    const a = await item('public', 'A title that stays here');
    const b = await item('public');
    await item('public');
    await look(T1);
    await edit(a.id, { description: 'New words.' });
    await setItemStatus(env.DB, b.id, 'private', ACTOR);
    const e = engine(202);
    await searchEnginesHourly(env.DB, LIVE, { fetch: e.fetch, now: T2 });
    expect(e.sent).toHaveLength(1);
    const [req] = e.sent;
    expect(req?.url).toBe(INDEXNOW_ENDPOINT);
    expect(req?.init.redirect).toBe('manual');
    expect(req?.init.signal).toBeInstanceOf(AbortSignal);
    // Exactly these three things: no title, reason or anything else.
    expect(req?.body).toEqual({
      host: 'gallery.example',
      key: INDEXNOW_KEY,
      urlList: [a.path, b.path].sort().map((p) => `https://gallery.example${p}`),
    });
    expect(await waiting()).toEqual([]);
    // The one that is no longer public leaves no trace here.
    expect(
      await env.DB.prepare('SELECT count(*) AS n FROM public_pages WHERE path = ?')
        .bind(b.path)
        .first('n'),
    ).toBe(0);
    expect(await searchEngineStatus(env.DB)).toMatchObject({
      toldAt: T2.toISOString(),
      toldCount: 2,
      failed: false,
      waiting: 0,
    });
    await searchEnginesHourly(env.DB, LIVE, { fetch: e.fetch, now: T3 });
    expect(e.sent).toHaveLength(1);
  });

  it('never sends a draft, private, wishlist, trashed or never-published item', async () => {
    const pub = await item('public');
    await look(T1);
    const draft = await item('draft', 'Secret draft');
    const priv = await item('private', 'Secret private');
    const wish = await createItem(env.DB, { title: 'Secret wish', kind: 'wishlist' }, ACTOR);
    const trashed = await item('draft', 'Secret trashed');
    await env.DB.prepare('UPDATE items SET deleted_at = ? WHERE id = ?')
      .bind(T1.toISOString(), trashed.id)
      .run();
    for (const h of [draft, priv]) await edit(h.id, { description: 'Edited.' });
    // Seen as a draft, published and hidden again between two looks: never told.
    const brief = await item('draft', 'Secret brief');
    await setItemStatus(env.DB, brief.id, 'public', ACTOR);
    await setItemStatus(env.DB, brief.id, 'private', ACTOR);
    await edit(pub.id, { description: 'Edited.' });
    const e = engine();
    await searchEnginesHourly(env.DB, LIVE, { fetch: e.fetch, now: T2 });
    expect(e.urls()).toEqual([`https://gallery.example${pub.path}`]);
    await env.DB.prepare('DELETE FROM search_engine_state').run();
    const all = engine();
    await tellAboutEveryPage(env.DB, LIVE, ACTOR, { fetch: all.fetch, now: T3 });
    const text = JSON.stringify(all.sent);
    for (const s of [draft.slug, priv.slug, wish.slug, trashed.slug, brief.slug, 'Secret'])
      expect(text).not.toContain(s);
  });

  it('a trashed item that was public is told once, as an address only', async () => {
    const a = await item('public');
    await look(T1);
    await env.DB.prepare('UPDATE items SET deleted_at = ? WHERE id = ?')
      .bind(T1.toISOString(), a.id)
      .run();
    const e = engine();
    await searchEnginesHourly(env.DB, LIVE, { fetch: e.fetch, now: T2 });
    expect(e.urls()).toEqual([`https://gallery.example${a.path}`]);
  });

  it.each([
    ['refused', async () => new Response(null, { status: 429 }), 'http_429'],
    ['a redirect', async () => new Response(null, { status: 302 }), 'http_302'],
    ['no connection', async () => Promise.reject(new Error('connect')), 'unreachable'],
    [
      'too slow',
      async () => Promise.reject(new DOMException('The operation timed out', 'TimeoutError')),
      'timeout',
    ],
  ])('%s: doesn’t throw, and the address waits for the next hour', async (_, answer, result) => {
    const a = await item('public');
    await look(T1);
    await edit(a.id, { description: 'Changed.' });
    await searchEnginesHourly(env.DB, LIVE, { fetch: answer, now: T2 });
    expect(await waiting()).toEqual([a.path]);
    expect(await searchEngineStatus(env.DB)).toMatchObject({ failed: true, waiting: 1 });
    expect(
      await env.DB.prepare('SELECT last_result FROM search_engine_state').first('last_result'),
    ).toBe(result);
    const e = engine();
    await searchEnginesHourly(env.DB, LIVE, { fetch: e.fetch, now: T3 });
    expect(e.urls()).toEqual([`https://gallery.example${a.path}`]);
  });

  it('a page that changed while it was being sent still waits', async () => {
    const a = await item('public');
    await look(T1);
    await edit(a.id, { description: 'One.' });
    await look(T2);
    await tellSearchEngines(env.DB, LIVE, {
      now: T2,
      fetch: async () => {
        await edit(a.id, { description: 'Two.' });
        await look(T3);
        return new Response(null, { status: 200 });
      },
    });
    expect(await waiting()).toEqual([a.path]);
  });

  it.each(['local', 'staging'] as const)('%s never calls out', async (ENVIRONMENT) => {
    const config = { ...LIVE, ENVIRONMENT };
    const a = await item('public');
    await look(T1);
    await edit(a.id, { description: 'Changed.' });
    const e = engine();
    await searchEnginesHourly(env.DB, config, { fetch: e.fetch, now: T2 });
    // The dates are kept there too; nothing is marked as waiting.
    expect((await dates()).get(a.path)).toBe(T2.toISOString());
    expect(await waiting()).toEqual([]);
    await expect(
      tellAboutEveryPage(env.DB, config, ACTOR, { fetch: e.fetch }),
    ).rejects.toBeInstanceOf(DomainError);
    expect(e.fetch).not.toHaveBeenCalled();
  });

  it('every page: exactly the sitemap’s addresses, audited, once a day', async () => {
    await item('public');
    await item('draft');
    const e = engine();
    const { sent } = await tellAboutEveryPage(env.DB, LIVE, ACTOR, { fetch: e.fetch, now: T1 });
    const expected = sitemapPaths(await listSitemap(env.DB)).map(
      (p) => `https://gallery.example${p.path}`,
    );
    expect(e.urls()).toEqual(expected);
    expect(sent).toBe(expected.length);
    expect(
      await env.DB.prepare(
        "SELECT count(*) AS n FROM audit_log WHERE action = 'search_engines.all'",
      ).first('n'),
    ).toBe(1);
    await expect(
      tellAboutEveryPage(env.DB, LIVE, ACTOR, { fetch: e.fetch, now: T2 }),
    ).rejects.toMatchObject({ details: { reason: 'search_engines_told_today' } });
    expect(e.sent).toHaveLength(1);
  });
});
