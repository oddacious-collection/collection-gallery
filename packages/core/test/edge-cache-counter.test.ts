/**
 * The change-counter cache (Train 8 lane A2, rec. 2 and rec. 5) through the
 * whole public pipeline, with the real database, the real Cache API of the
 * test runtime (one cache per test) and a fake clock.
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { randomKey, ulid } from '../src/ids.ts';
import { RULE_HEADER } from '../src/seclog.ts';
import {
  TRACKING_PARAMS,
  cacheableAddress,
  createPublicPipeline,
  edgeCacheFor,
  knownPublicVersion,
  resetPublicVersionForTests,
  servePublicMedia,
} from '../src/public/index.ts';
import { PUBLIC_ORIGIN, publicEnv } from './helpers.ts';

const cachingEnv = publicEnv({ EDGE_CACHE_SECONDS: '3600' });
let n = 0;
const freshCache = () => caches.open(`counter-cache-${Date.now()}-${n++}`);

let clock = 0;
const now = () => clock;
beforeEach(() => {
  resetPublicVersionForTests();
  clock = Date.now();
});

type App = (req: Request) => Promise<Response>;
interface Limiter {
  limit(o: { key: string }): Promise<{ success: boolean }>;
}

async function call(
  app: App,
  path: string,
  opts: {
    cache?: Cache | null;
    init?: RequestInit;
    db?: D1Database;
    limiter?: Limiter;
    environment?: Record<string, unknown>;
    deploy?: string;
  } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  const res = await createPublicPipeline(app, {
    cache: () => opts.cache ?? null,
    publicVersion: () => ({ db: opts.db ?? env.DB }),
    now,
    ...(opts.limiter ? { renderLimiter: () => opts.limiter as Limiter } : {}),
    ...(opts.deploy ? { deployVersion: () => opts.deploy } : {}),
  })(new Request(`${PUBLIC_ORIGIN}${path}`, opts.init), opts.environment ?? cachingEnv, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

// ------------------------------------------------------------ a small "site"

const PUBLIC = "status = 'public' AND kind = 'owned' AND deleted_at IS NULL";

/**
 * A stand-in for the Astro app: each surface reads the database with the
 * public rules, as the real pages do.
 */
function siteApp(cache: Cache, calls: string[] = []): App {
  return async (req) => {
    const url = new URL(req.url);
    calls.push(url.pathname + url.search);
    const html = (s: string, status = 200) =>
      new Response(s, { status, headers: { 'content-type': 'text/html' } });
    const item = async (slug: string) =>
      env.DB.prepare(
        `SELECT i.title AS title,
           (SELECT group_concat(c.name) FROM item_categories ic JOIN categories c ON c.id = ic.category_id WHERE ic.item_id = i.id) AS cats,
           (SELECT group_concat(v.key) FROM media m JOIN media_variants v ON v.media_id = m.id WHERE m.item_id = i.id AND m.deleted_at IS NULL) AS files
         FROM items i WHERE i.slug = ? AND ${PUBLIC.replace(/(status|kind|deleted_at)/g, 'i.$1')}`,
      )
        .bind(slug)
        .first<{ title: string; cats: string | null; files: string | null }>();
    const all = async () =>
      (
        await env.DB.prepare(`SELECT slug, title FROM items WHERE ${PUBLIC} ORDER BY slug`).all<{
          slug: string;
          title: string;
        }>()
      ).results;
    let m: RegExpExecArray | null;
    if (url.pathname === '/busy') {
      return new Response('busy page', {
        status: 503,
        headers: { 'cache-control': 'no-store', [RULE_HEADER]: 'busy' },
      });
    }
    if ((m = /^\/(?:embed\/)?item\/([^/]+)$/.exec(url.pathname))) {
      const it = await item(decodeURIComponent(m[1] ?? ''));
      return it
        ? html(`${it.title} | ${it.cats ?? ''} | ${it.files ?? ''}`)
        : html('not found', 404);
    }
    if ((m = /^\/category\/([^/]+)$/.exec(url.pathname))) {
      const c = await env.DB.prepare('SELECT name FROM categories WHERE slug = ?')
        .bind(m[1] ?? '')
        .first<{ name: string }>();
      return c ? html(`category ${c.name}`) : html('not found', 404);
    }
    if (url.pathname === '/feed' || url.pathname === '/sitemap.xml' || url.pathname === '/') {
      return html((await all()).map((r) => `${r.slug}:${r.title}`).join('\n'));
    }
    if ((m = /^\/media\/([^/]+)$/.exec(url.pathname))) {
      const edge = edgeCacheFor(3600, () => undefined, cache, knownPublicVersion(), now);
      return (
        (await servePublicMedia(env.DB, env.MEDIA_PUBLIC, m[1] ?? '', req, edge)) ??
        new Response('Not found\n', { status: 404, headers: { 'cache-control': 'no-store' } })
      );
    }
    if (url.pathname === '/search') return html(`results for ${url.searchParams.get('q')}`);
    return html('not found', 404);
  };
}

async function makeSite() {
  const t = new Date().toISOString();
  const id = ulid();
  const slug = `meteorite-${id.toLowerCase()}`;
  const catId = ulid();
  const catSlug = `rocks-${catId.toLowerCase()}`;
  const mediaId = ulid();
  const key = randomKey();
  const other = `other-${id.toLowerCase()}`;
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    ).bind(catId, 'Rocks', catSlug, t, t),
    env.DB.prepare(
      "INSERT INTO items (id, slug, status, title, created_at, updated_at) VALUES (?, ?, 'public', 'Gibeon', ?, ?)",
    ).bind(id, slug, t, t),
    // A draft that will be published later (its 404 must be replaced).
    env.DB.prepare(
      "INSERT INTO items (id, slug, status, title, created_at, updated_at) VALUES (?, ?, 'draft', 'Later', ?, ?)",
    ).bind(ulid(), other, t, t),
    env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)').bind(
      id,
      catId,
    ),
    env.DB.prepare(
      `INSERT INTO media (id, item_id, position, kind, original_key, width, height, created_at)
       VALUES (?, ?, 0, 'image', ?, 800, 600, ?)`,
    ).bind(mediaId, id, randomKey(), t),
    env.DB.prepare(
      `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
       VALUES (?, ?, 'image', 800, 600, 'image/webp', 4)`,
    ).bind(key, mediaId),
  ]);
  await env.MEDIA_PUBLIC.put(key, new Uint8Array([1, 2, 3, 4]));
  return { id, slug, catId, catSlug, mediaId, key, other };
}

describe('hiding reaches every cached surface within ~15 s (fake clock)', () => {
  async function surfaces(site: Awaited<ReturnType<typeof makeSite>>, app: App, cache: Cache) {
    const text = async (path: string) => {
      const res = await call(app, path, { cache });
      return { status: res.status, body: await res.text() };
    };
    return {
      page: await text(`/item/${site.slug}`),
      embed: await text(`/embed/item/${site.slug}`),
      feed: await text('/feed?offset=0&limit=50'),
      sitemap: await text('/sitemap.xml'),
      category: await text(`/category/${site.catSlug}`),
      file: (await call(app, `/media/${site.key}`, { cache })).status,
      later: (await call(app, `/item/${site.other}`, { cache })).status,
    };
  }

  /** Primes every surface, hides via `change`, then steps the clock until all show it. */
  async function hideAndWatch(
    change: (site: Awaited<ReturnType<typeof makeSite>>) => Promise<void>,
    gone: (
      s: Awaited<ReturnType<typeof surfaces>>,
      site: Awaited<ReturnType<typeof makeSite>>,
    ) => boolean,
  ) {
    const site = await makeSite();
    const cache = await freshCache();
    const calls: string[] = [];
    const app = siteApp(cache, calls);
    const before = await surfaces(site, app, cache);
    expect(before.page.body).toContain('Gibeon');
    expect(before.file).toBe(200);
    // Every surface is now a copy: asking again renders nothing (a file
    // always reaches its route, which keeps its verdict and bytes itself).
    clock += 1_000;
    const renders = () => calls.filter((c) => !c.startsWith('/media/')).length;
    const rendered = renders();
    const again = await surfaces(site, app, cache);
    expect(again).toEqual(before);
    expect(renders()).toBe(rendered);

    await change(site);
    const start = clock;
    let after = again;
    while (!gone(after, site) && clock - start <= 20_000) {
      clock += 1_000;
      after = await surfaces(site, app, cache);
    }
    expect(gone(after, site), JSON.stringify(after)).toBe(true);
    // Within the data centre copy's 10 s plus one isolate check (2 s), well
    // inside the 60 s rule.
    expect(clock - start).toBeLessThanOrEqual(15_000);
    return after;
  }

  it('an item made private: page, embed, feed, sitemap, photo; and a draft published replaces its 404', async () => {
    const after = await hideAndWatch(
      async (site) => {
        await env.DB.batch([
          env.DB.prepare("UPDATE items SET status = 'private' WHERE id = ?").bind(site.id),
          env.DB.prepare("UPDATE items SET status = 'public' WHERE slug = ?").bind(site.other),
        ]);
      },
      (s, site) =>
        s.page.status === 404 &&
        s.embed.status === 404 &&
        !s.feed.body.includes(site.slug) &&
        !s.sitemap.body.includes(site.slug) &&
        s.file === 404 &&
        s.later === 200,
    );
    expect(after.feed.body).toContain('Later');
  });

  it('a photo removed: gone from the page and its file 404s', async () => {
    await hideAndWatch(
      async (site) => {
        await env.DB.prepare('UPDATE media SET deleted_at = ? WHERE id = ?')
          .bind(new Date().toISOString(), site.mediaId)
          .run();
      },
      (s, site) => s.file === 404 && s.page.status === 200 && !s.page.body.includes(site.key),
    );
  });

  it('a category renamed and another deleted: the pages follow', async () => {
    await hideAndWatch(
      async (site) => {
        await env.DB.prepare("UPDATE categories SET name = 'Stones' WHERE id = ?")
          .bind(site.catId)
          .run();
      },
      (s) => s.category.body === 'category Stones' && s.page.body.includes('Stones'),
    );
    const site = await makeSite();
    const cache = await freshCache();
    const app = siteApp(cache);
    expect((await call(app, `/category/${site.catSlug}`, { cache })).status).toBe(200);
    await env.DB.batch([
      env.DB.prepare('DELETE FROM item_categories WHERE category_id = ?').bind(site.catId),
      env.DB.prepare('DELETE FROM category_closure WHERE ancestor_id = ?').bind(site.catId),
      env.DB.prepare('DELETE FROM categories WHERE id = ?').bind(site.catId),
    ]);
    clock += 12_001;
    expect((await call(app, `/category/${site.catSlug}`, { cache })).status).toBe(404);
  });

  it('a photo hit needs no database; nor does a "not public" verdict', async () => {
    const site = await makeSite();
    const cache = await freshCache();
    const app = siteApp(cache);
    expect((await call(app, `/media/${site.key}`, { cache })).status).toBe(200);
    const missing = randomKey();
    expect((await call(app, `/media/${missing}`, { cache })).status).toBe(404);
    clock += 500;
    const prepare = vi.spyOn(env.DB, 'prepare');
    expect((await call(app, `/media/${site.key}`, { cache })).status).toBe(200);
    expect((await call(app, `/media/${missing}`, { cache })).status).toBe(404);
    expect(prepare).not.toHaveBeenCalled();
    prepare.mockRestore();
  });
});

describe('a deploy makes old copies unreachable', () => {
  it('copies rendered by another Worker version are never served', async () => {
    const cache = await freshCache();
    let body = 'old code';
    const app = vi.fn(async () => new Response(body, { headers: { 'content-type': 'text/html' } }));
    await call(app, '/item/x', { cache, deploy: 'version-1' });
    clock += 1_000;
    expect(await (await call(app, '/item/x', { cache, deploy: 'version-1' })).text()).toBe(
      'old code',
    );
    body = 'new code';
    expect(await (await call(app, '/item/x', { cache, deploy: 'version-2' })).text()).toBe(
      'new code',
    );
    // During a gradual rollout the old version still sees its own copy, and
    // the new one never sees it.
    expect(await (await call(app, '/item/x', { cache, deploy: 'version-1' })).text()).toBe(
      'old code',
    );
    expect(app).toHaveBeenCalledTimes(2);
  });

  it('media verdicts too', async () => {
    const site = await makeSite();
    const cache = await freshCache();
    const pending: Promise<unknown>[] = [];
    const stamp = { value: '1', confirmedAt: clock };
    const edgeOf = (deploy: string) =>
      edgeCacheFor(3600, (p) => pending.push(p), cache, stamp, now, deploy);
    const serve = (deploy: string) =>
      servePublicMedia(
        env.DB,
        env.MEDIA_PUBLIC,
        site.key,
        new Request(`${PUBLIC_ORIGIN}/media/${site.key}`),
        edgeOf(deploy),
      );
    expect((await serve('a'))?.status).toBe(200);
    await Promise.all(pending);
    const prepare = vi.spyOn(env.DB, 'prepare');
    await serve('a');
    expect(prepare).not.toHaveBeenCalled();
    await serve('b');
    expect(prepare).toHaveBeenCalled();
    prepare.mockRestore();
  });
});

describe('stale counter: nothing cached is served on a stamp 60 s old', () => {
  it('serves copies while the stamp is < 60 s old, then the busy page', async () => {
    const cache = await freshCache();
    let fail = false;
    const db = {
      prepare: () => ({
        first: async () => {
          if (fail) throw new Error('D1 DB is overloaded');
          return { version: 42 };
        },
      }),
    } as unknown as D1Database;
    const app = vi.fn(async (req: Request) =>
      new URL(req.url).pathname === '/busy'
        ? new Response('busy page', { status: 503, headers: { 'cache-control': 'no-store' } })
        : new Response('<p>copy</p>', { headers: { 'content-type': 'text/html' } }),
    );
    const confirmed = clock;
    expect((await call(app, '/item/x', { cache, db })).status).toBe(200);
    fail = true;
    // Also the data centre's copy of the counter is gone.
    await cache.delete(`${PUBLIC_ORIGIN}/.cg-cache/public-version`);
    clock = confirmed + 59_999;
    const hit = await call(app, '/item/x', { cache, db });
    expect(await hit.text()).toBe('<p>copy</p>');
    expect(app).toHaveBeenCalledOnce();
    clock = confirmed + 60_000;
    const late = await call(app, '/item/x', { cache, db });
    expect(late.status).toBe(503);
    expect(await late.text()).toBe('busy page');
    expect(late.headers.get('cache-control')).toBe('no-store');
    expect(late.headers.get('retry-after')).toBeNull();
    expect(late.headers.get(RULE_HEADER)).toBeNull();
    // Only the busy page was asked for, never the page itself.
    expect(app.mock.calls.map((c) => new URL((c[0] as Request).url).pathname)).toEqual([
      '/item/x',
      '/busy',
    ]);
    // Files too.
    expect((await call(app, `/media/${randomKey()}`, { cache, db })).status).toBe(503);
  });

  it('before any confirmation (database down from the start): the busy page', async () => {
    const cache = await freshCache();
    const db = {
      prepare: () => ({
        first: async () => {
          throw new Error('D1 DB is overloaded');
        },
      }),
    } as unknown as D1Database;
    const app = vi.fn(async () => new Response('page'));
    const res = await call(app, '/item/x', { cache, db });
    expect(res.status).toBe(503);
    // No busy page from the app (it answered 200): the plain 503.
    expect(await res.text()).toBe('The site is busy. Please try again later.\n');
  });

  it('caching off (local, staging): no counter needed, everything live', async () => {
    const db = {
      prepare: () => ({
        first: async () => {
          throw new Error('down');
        },
      }),
    } as unknown as D1Database;
    const app = vi.fn(async () => new Response('page'));
    const res = await call(app, '/item/x', {
      cache: await freshCache(),
      db,
      environment: publicEnv(),
    });
    expect(res.status).toBe(200);
  });
});

describe('collapsing identical renders in one isolate', () => {
  it('one render per key; the others get a copy', async () => {
    const cache = await freshCache();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const app = vi.fn(async () => {
      await gate;
      return new Response('<p>once</p>', { headers: { 'content-type': 'text/html' } });
    });
    // Confirm the counter first, so all requests share one key.
    await call(
      vi.fn(async () => new Response('x')),
      '/about',
      { cache },
    );
    const all = Array.from({ length: 10 }, () => call(app, '/item/hot', { cache }));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const answers = await Promise.all(all);
    expect(app).toHaveBeenCalledOnce();
    for (const a of answers) expect(await a.text()).toBe('<p>once</p>');
  });

  it('an answer that may not be stored for everyone is never shared', async () => {
    const cache = await freshCache();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let i = 0;
    const app = vi.fn(async () => {
      await gate;
      i++;
      return new Response(`mine ${i}`, { headers: { 'cache-control': 'no-store' } });
    });
    await call(
      vi.fn(async () => new Response('x')),
      '/about',
      { cache },
    );
    const all = Array.from({ length: 3 }, () => call(app, '/item/own', { cache }));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const bodies = await Promise.all(all.map(async (a) => (await a).text()));
    expect(app).toHaveBeenCalledTimes(3);
    expect(new Set(bodies).size).toBe(3);
  });

  it('a failed render gives the waiting requests the busy page too', async () => {
    const cache = await freshCache();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const app = vi.fn(async (req: Request) => {
      if (new URL(req.url).pathname === '/busy') return new Response('busy page', { status: 503 });
      await gate;
      throw new Error('D1 DB is overloaded');
    });
    await call(
      vi.fn(async () => new Response('x')),
      '/about',
      { cache },
    );
    const all = Array.from({ length: 4 }, () => call(app, '/item/broken', { cache }));
    await new Promise((r) => setTimeout(r, 20));
    release();
    const answers = await Promise.all(all);
    for (const a of answers) expect(a.status).toBe(503);
    const renders = app.mock.calls.filter(
      (c) => new URL((c[0] as Request).url).pathname !== '/busy',
    );
    expect(renders).toHaveLength(1);
  });
});

describe('renderOnce, directly', () => {
  it('a waiting request renders its own if the first takes too long', async () => {
    const { renderOnce } = await import('../src/public/edge-cache.ts');
    const key = `k-${Math.random()}`;
    const stuck = renderOnce(key, () => new Promise<never>(() => undefined));
    void stuck.catch(() => undefined);
    const own = await renderOnce(
      key,
      async () => ({ rule: '', response: new Response('mine') }),
      20,
    );
    expect(await own.response.text()).toBe('mine');
    expect(own.store).toBeNull();
  });

  it('a render stuck longer than the wait no longer holds its key', async () => {
    const { renderOnce } = await import('../src/public/edge-cache.ts');
    const key = `k-${Math.random()}`;
    void renderOnce(key, () => new Promise<never>(() => undefined), 10).catch(() => undefined);
    await new Promise((r) => setTimeout(r, 15));
    // Takes the key over at once (no wait) and its answer can be stored.
    const next = await renderOnce(
      key,
      async () => ({ rule: '', response: new Response('fresh') }),
      10,
    );
    expect(await next.response.text()).toBe('fresh');
    expect(next.store).not.toBeNull();
  });
});

describe('search and the other live routes are never cached', () => {
  it.each(['/search?q=iron', '/feed?q=iron&offset=0&limit=2', '/slideshow', '/contact'])(
    '%s renders every time',
    async (path) => {
      const cache = await freshCache();
      const app = vi.fn(
        async () => new Response('live', { headers: { 'content-type': 'text/html' } }),
      );
      await call(app, path, { cache });
      clock += 1_000;
      await call(app, path, { cache });
      expect(app).toHaveBeenCalledTimes(2);
    },
  );
});

describe('key hygiene', () => {
  it('drops tracking parameters: the same copy, and the app never sees them', async () => {
    const cache = await freshCache();
    const seen: string[] = [];
    const app = vi.fn(async (req: Request) => {
      seen.push(req.url);
      return new Response('page', { headers: { 'content-type': 'text/html' } });
    });
    for (const t of TRACKING_PARAMS.concat(['utm_source', 'utm_campaign']))
      expect(cacheableAddress(new URL(`${PUBLIC_ORIGIN}/item/x?${t}=1`))?.redirect).toBeNull();
    await call(app, '/item/x?in=rocks&utm_source=reddit&fbclid=abc', { cache });
    expect(seen).toEqual([`${PUBLIC_ORIGIN}/item/x?in=rocks`]);
    clock += 1_000;
    await call(app, '/item/x?gclid=1&in=rocks', { cache });
    await call(app, '/item/x?in=rocks', { cache });
    expect(app).toHaveBeenCalledOnce();
  });

  it('sorts parameters: one copy however they are ordered (repeated ones keep their order)', async () => {
    const a = cacheableAddress(new URL(`${PUBLIC_ORIGIN}/?tag=b&sort=oldest&tag=a`));
    const b = cacheableAddress(new URL(`${PUBLIC_ORIGIN}/?sort=oldest&tag=b&tag=a`));
    expect(a?.url.toString()).toBe(b?.url.toString());
    expect(a?.url.search).toBe('?sort=oldest&tag=b&tag=a');
  });

  it('an unknown parameter gets a 301 to the clean address, without the app or the database', async () => {
    const app = vi.fn(async () => new Response('page'));
    const db = { prepare: vi.fn() } as unknown as D1Database;
    for (const [from, to] of [
      ['/item/x?junk=1', '/item/x'],
      ['/item/x?in=rocks&junk=2&utm_source=x', '/item/x?in=rocks'],
      ['/about?page=2', '/about'],
      ['/collections?view=grid', '/collections'],
      ['/embed/item/x?w=1', '/embed/item/x'],
      ['/item/x/similar?view=list&x=1', '/item/x/similar?view=list'],
      ['/feed?offset=2&limit=2&cb=123', '/feed?limit=2&offset=2'],
    ] as const) {
      const res = await call(app, from, { cache: await freshCache(), db });
      expect(res.status, from).toBe(301);
      expect(res.headers.get('location'), from).toBe(to);
      // Never cached "forever" by browsers.
      expect(res.headers.get('cache-control'), from).toBe('public, max-age=3600');
    }
    expect(app).not.toHaveBeenCalled();
  });

  it('keeps every parameter the site itself puts in its links', async () => {
    const { contextQuery, differentHref } = await import('../../../apps/public/src/lib/context.ts');
    const contexts = [
      { kind: 'all' as const },
      { kind: 'all' as const, sort: 'oldest' as const },
      { kind: 'category' as const, slug: 'rocks', descendants: false },
      {
        kind: 'category' as const,
        slug: 'rocks',
        descendants: true,
        filters: {
          categories: ['a', 'b'],
          tags: ['x', 'y'],
          from: '2020-01',
          to: '2024-12',
          fields: [{ key: 'weight', value: '10', min: 1, max: 20 }],
        },
        away: ['books'],
        sort: 'title' as const,
      },
      { kind: 'search' as const, q: 'iron', category: 'rocks' },
      { kind: 'all' as const, shuffle: { code: 'abcdefgh', n: 3 } },
    ];
    /** A list page's own address for a context: `/` or `/category/<slug>` with its options. */
    const listPage = (c: (typeof contexts)[number]) => {
      const p = new URLSearchParams(contextQuery(c));
      p.delete('in');
      const q = p.toString() ? `?${p.toString()}` : '';
      return c.kind === 'category' ? `/category/${c.slug}${q}` : `/${q}`;
    };
    const links = [
      ...contexts.flatMap((c) =>
        c.kind === 'search'
          ? [`/item/some-slug${contextQuery(c)}`]
          : [
              `/item/some-slug${contextQuery(c)}`,
              listPage(c),
              `/feed${contextQuery(c)}${contextQuery(c) ? '&' : '?'}offset=6&limit=2`,
            ],
      ),
      '/?tag=iron',
      '/?page=2&view=grid',
      '/category/rocks?sub=0&view=list',
      '/category/rocks?view=masonry&page=3&sort=oldest',
      '/item/x/similar?view=list',
      '/item/x/photo/2',
      differentHref({ categories: [{ trail: [{ slug: 'rocks' }] }] }),
    ];
    const sorted = (u: URL) => [...u.searchParams].map((kv) => kv.join('=')).sort();
    for (const link of links) {
      const url = new URL(`${PUBLIC_ORIGIN}${link}`);
      const address = cacheableAddress(url);
      expect(address?.redirect ?? null, link).toBeNull();
      // Nothing the site puts in a link is dropped or changed by normalising.
      if (address) expect(sorted(address.url), link).toEqual(sorted(url));
    }
  });

  it('normalises values the way the pages read them, so nonsense makes no new copy', () => {
    const clean = (path: string) => {
      const a = cacheableAddress(new URL(`${PUBLIC_ORIGIN}${path}`));
      return a ? `${a.url.pathname}${a.url.search}` : null;
    };
    for (const [from, to] of [
      ['/?page=02', '/?page=2'],
      ['/?page=1', '/'],
      ['/?page=abc', '/'],
      ['/?page=99999', '/?page=1000'],
      ['/?page=3&page=4', '/?page=3'],
      ['/?sort=junk', '/'],
      ['/?view=huge', '/'],
      ['/?view=grid', '/?view=grid'],
      ['/?n=5', '/'],
      ['/?shuffle=abcdefgh&n=0', '/?n=1&shuffle=abcdefgh'],
      ['/?shuffle=BAD&n=4', '/'],
      ['/?from=2020-13&to=2021-01', '/?to=2021-01'],
      ['/?tag=a&tag=a&tag=Bad%20Tag&tag=%20b%20', '/?tag=a&tag=b'],
      ['/?f.weight.min=heavy&f.weight=%20iron%20', '/?f.weight=iron'],
      ['/category/rocks?sub=1', '/category/rocks'],
      ['/category/rocks?sub=0', '/category/rocks?sub=0'],
      ['/feed?offset=-5&limit=99', '/feed?limit=5&offset=0'],
      ['/feed?offset=x&limit=y', '/feed'],
      ['/feed?in=Not%20A%20Slug', '/feed'],
      ['/item/x/similar?view=grid', '/item/x/similar'],
    ] as const) {
      expect(clean(from), from).toBe(to);
    }
  });

  it('each route allows only what its page reads', () => {
    const redirected = (path: string) =>
      cacheableAddress(new URL(`${PUBLIC_ORIGIN}${path}`))?.redirect ?? null;
    // Home: no list context of its own (q, in, sub) and no feed offsets.
    for (const p of ['/?q=iron', '/?in=rocks', '/?sub=0', '/?offset=6', '/?limit=2'])
      expect(redirected(p), p).toBe('/');
    // A category page has no `in`; an item page no page or view.
    expect(redirected('/category/rocks?in=other')).toBe('/category/rocks');
    expect(redirected('/item/x?page=2')).toBe('/item/x');
    expect(redirected('/item/x?view=grid')).toBe('/item/x');
  });

  it('an item page or a feed with a search is never kept (built from the remembered search)', async () => {
    expect(cacheableAddress(new URL(`${PUBLIC_ORIGIN}/item/x?q=iron`))).toBeNull();
    expect(cacheableAddress(new URL(`${PUBLIC_ORIGIN}/feed?q=iron`))).toBeNull();
    const cache = await freshCache();
    const app = vi.fn(
      async () => new Response('item', { headers: { 'content-type': 'text/html' } }),
    );
    await call(app, '/item/x?q=iron', { cache });
    clock += 1_000;
    await call(app, '/item/x?q=iron', { cache });
    expect(app).toHaveBeenCalledTimes(2);
  });
});

describe("rec. 5: a per-visitor limit on renders the cache couldn't answer", () => {
  const counting = (allow: boolean) => {
    const keys: string[] = [];
    return {
      keys,
      limiter: {
        limit: async ({ key }: { key: string }) => {
          keys.push(key);
          return { success: allow };
        },
      },
    };
  };
  const busyApp = () =>
    vi.fn(async (req: Request) =>
      new URL(req.url).pathname === '/busy'
        ? new Response('busy page', { status: 503, headers: { 'cache-control': 'no-store' } })
        : new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } }),
    );

  it('over the limit: the busy page as 429, checked before rendering, nothing about the limit', async () => {
    const app = busyApp();
    const { limiter, keys } = counting(false);
    const res = await call(app, '/item/x', {
      cache: await freshCache(),
      limiter,
      init: { headers: { 'cf-connecting-ip': '2001:db8:1:2:3:4:5:6' } },
    });
    expect(res.status).toBe(429);
    expect(await res.text()).toBe('busy page');
    expect(res.headers.get('retry-after')).toBeNull();
    expect(res.headers.get(RULE_HEADER)).toBeNull();
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(app.mock.calls.map((c) => new URL((c[0] as Request).url).pathname)).toEqual(['/busy']);
    // The visitor as D-103 counts them: IPv6 by its /64.
    expect(keys).toEqual(['render:2001:0db8:0001:0002::/64']);
  });

  it('counts misses (pages, 404s, slideshow) but never hits, photos, search, likes or beacons', async () => {
    const cache = await freshCache();
    const app = busyApp();
    const { limiter, keys } = counting(true);
    await call(app, '/item/x', { cache, limiter });
    clock += 1_000;
    await call(app, '/item/x', { cache, limiter }); // a hit
    await call(app, '/no-such-page', { cache, limiter });
    await call(app, '/slideshow', { cache, limiter });
    await call(app, '/search?q=iron', { cache, limiter });
    await call(app, '/feed?q=iron', { cache, limiter });
    await call(app, '/like?s=x', { cache, limiter });
    await call(app, '/shuffle', { cache, limiter });
    await call(app, `/media/${randomKey()}`, { cache, limiter });
    expect(keys).toHaveLength(3);
  });

  it('applies with caching off too (local and staging have a high limit instead)', async () => {
    const app = busyApp();
    const { limiter } = counting(false);
    const res = await call(app, '/item/x', { limiter, environment: publicEnv() });
    expect(res.status).toBe(429);
  });
});

describe('the busy page (I-2)', () => {
  it.each(['/busy', '/500'])('from outside, %s is the ordinary 404', async (path) => {
    const app = vi.fn(async (req: Request) =>
      ['/busy', '/500'].includes(new URL(req.url).pathname)
        ? new Response('busy page', { status: 503 })
        : new Response('the 404 page', { status: 404 }),
    );
    for (const method of ['GET', 'HEAD']) {
      const res = await call(app, path, { init: { method } });
      expect(res.status).toBe(404);
      if (method === 'GET') expect(await res.text()).toBe('the 404 page');
    }
  });

  it('a render that throws gives the busy page, not a bare 500', async () => {
    const app = vi.fn(async (req: Request) => {
      if (new URL(req.url).pathname === '/busy') return new Response('busy page', { status: 503 });
      throw new Error('D1 DB is overloaded');
    });
    const res = await call(app, '/search?q=x');
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('busy page');
  });

  it.each([
    ['Astro error page (500.astro, status forced to 500)', '/item/x', 'busy'],
    ['API route that throws (bare 500)', '/like?s=x', ''],
    ['photo route that throws (bare 500)', '/media/a.webp', ''],
    ['a 502 from anywhere', '/feed?offset=1', ''],
  ])('an app server error is never sent: %s → the busy page, 503', async (_, path, rule) => {
    const app = vi.fn(async (req: Request) => {
      if (new URL(req.url).pathname === '/busy') {
        return new Response('busy page', { status: 503, headers: { [RULE_HEADER]: 'busy' } });
      }
      return new Response('error page', {
        status: path === '/feed?offset=1' ? 502 : 500,
        headers: rule ? { [RULE_HEADER]: rule } : {},
      });
    });
    const res = await call(app, path);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('busy page');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('retry-after')).toBeNull();
    expect(res.headers.get(RULE_HEADER)).toBeNull();
  });

  it('when the app has no busy page, the plain 503', async () => {
    const app = vi.fn(async () => {
      throw new Error('everything is down');
    });
    const res = await call(app, '/item/x');
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('The site is busy. Please try again later.\n');
  });
});
