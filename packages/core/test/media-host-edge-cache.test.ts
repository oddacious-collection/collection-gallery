/**
 * M7 steps 4 and 5 in the public pipeline: media on its own host (D-66 (7),
 * ABU-03, MED-11) and edge caching through the Cache API (D-45, D-113 (6)).
 * The real Cache API of the test runtime is used, one cache per test.
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env as testEnv } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PublicConfigSchema, loadConfig } from '../src/config.ts';
import { RULE_HEADER } from '../src/seclog.ts';
import {
  EDGE_CC_HEADER,
  EDGE_STORED_HEADER,
  cachedPage,
  createPublicPipeline,
  pageCacheable,
  storePage,
  type EdgeCache,
} from '../src/public/index.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { randomKey } from '../src/ids.ts';
import {
  cachedFile,
  edgeCacheFor,
  storeFile,
  type SharedAnswer,
} from '../src/public/edge-cache.ts';
import { servePublicMedia } from '../src/public/media.ts';
import { knownPublicVersion, resetPublicVersionForTests } from '../src/public/public-version.ts';
import { SEARCH_PHOTO_HEADER, fromSearchResults } from '../src/public/search-hosts.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';
import { PUBLIC_ORIGIN, publicEnv } from './helpers.ts';

const MEDIA_ORIGIN = 'https://media.example.test';
let n = 0;
const freshCache = () => caches.open(`edge-test-${Date.now()}-${n++}`);

async function call(
  app: (req: Request) => Promise<Response>,
  url: string,
  {
    env = publicEnv({ MEDIA_ORIGIN }),
    init = {},
    cache = null as Cache | null,
  }: { env?: Record<string, unknown>; init?: RequestInit; cache?: Cache | null } = {},
): Promise<Response> {
  const ctx = createExecutionContext();
  // With a cache, the change counter too (Train 8): copies are keyed by it.
  const res = await createPublicPipeline(app, {
    cache: () => cache,
    ...(cache ? { publicVersion: () => ({ db: testEnv.DB }) } : {}),
  })(new Request(url, init), env, ctx);
  await waitOnExecutionContext(ctx);
  return res;
}

describe('media on its own host (M7 step 4)', () => {
  it('serves files only on the media host, with CORS for the public site only', async () => {
    const app = vi.fn(
      async () => new Response('bytes', { headers: { 'content-type': 'image/webp' } }),
    );
    const res = await call(app, `${MEDIA_ORIGIN}/media/abc`);
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBe(PUBLIC_ORIGIN);
    expect(res.headers.get('access-control-allow-credentials')).toBeNull();
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-site');
    expect(res.headers.get('vary')).toBeNull();
    expect(app).toHaveBeenCalledOnce();
  });

  it('answers the same 404 for anything else on the media host, and for files on the public host', async () => {
    const app = vi.fn(async () => new Response('page'));
    const bodies = new Set<string>();
    for (const url of [
      `${MEDIA_ORIGIN}/`,
      `${MEDIA_ORIGIN}/item/x`,
      `${MEDIA_ORIGIN}/robots.txt`,
      // Only /media/<key>: nothing deeper, nothing shorter (M7 review).
      `${MEDIA_ORIGIN}/media/`,
      `${MEDIA_ORIGIN}/media/a/b`,
      `${PUBLIC_ORIGIN}/media/abc`,
    ]) {
      const res = await call(app, url);
      expect(res.status, url).toBe(404);
      expect(res.headers.get('set-cookie')).toBeNull();
      bodies.add(await res.text());
    }
    expect(bodies.size).toBe(1);
    expect(app).not.toHaveBeenCalled();
  });

  it('takes no POST on the media host, not even the contact form', async () => {
    const app = vi.fn(async () => new Response('x'));
    const res = await call(app, `${MEDIA_ORIGIN}/contact`, { init: { method: 'POST' } });
    expect(res.status).toBe(405);
    expect(app).not.toHaveBeenCalled();
  });

  it('names the media host in pages’ CSP (img-src, media-src) and sends no CORS from the public host', async () => {
    const res = await call(async () => {
      const r = new Response('<p>page</p>', { headers: { 'content-type': 'text/html' } });
      // An app can never set CORS itself.
      r.headers.set('access-control-allow-origin', '*');
      return r;
    }, `${PUBLIC_ORIGIN}/item/x`);
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toContain(`img-src 'self' ${MEDIA_ORIGIN};`);
    expect(csp).toContain(`media-src 'self' ${MEDIA_ORIGIN};`);
    expect(csp).toContain("connect-src 'self';");
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
  });

  it('without MEDIA_ORIGIN (staging, D-25) the public host serves /media/ itself', async () => {
    const app = vi.fn(async () => new Response('bytes'));
    const res = await call(app, `${PUBLIC_ORIGIN}/media/abc`, { env: publicEnv() });
    expect(res.status).toBe(200);
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    expect(res.headers.get('content-security-policy')).toContain("img-src 'self';");
  });

  it('checks the media host’s configuration', () => {
    const parse = (o: Record<string, unknown>) =>
      PublicConfigSchema.safeParse(publicEnv(o)).success;
    expect(parse({ MEDIA_ORIGIN })).toBe(true);
    expect(parse({ MEDIA_ORIGIN: PUBLIC_ORIGIN })).toBe(false);
    expect(parse({ MEDIA_ORIGIN: 'http://media.example.test' })).toBe(false);
    expect(parse({ MEDIA_ORIGIN: `${MEDIA_ORIGIN}/files` })).toBe(false);
    expect(parse({ EDGE_CACHE_SECONDS: '60' })).toBe(true);
    // Train 8: an hour is the ceiling (the change counter does the rest).
    expect(parse({ EDGE_CACHE_SECONDS: '3600' })).toBe(true);
    expect(parse({ EDGE_CACHE_SECONDS: 3601 })).toBe(false);
    expect(parse({ EDGE_CACHE_SECONDS: 'soon' })).toBe(false);
    expect(
      loadConfig(PublicConfigSchema, publicEnv({ EDGE_CACHE_SECONDS: '30' })).EDGE_CACHE_SECONDS,
    ).toBe(30);
  });
});

describe('photos on Google and Bing result pages (MED-11, D-218)', () => {
  const google = { referer: 'https://www.google.com/' };
  const noted = async () =>
    new Response('bytes', {
      headers: { 'content-type': 'image/webp', 'x-cg-search-photo': '1' },
    });
  const corp = (r: Response) => r.headers.get('cross-origin-resource-policy');

  it('the route’s note relaxes that answer, and never leaves', async () => {
    const res = await call(noted, `${MEDIA_ORIGIN}/media/abc`, { init: { headers: google } });
    expect(corp(res)).toBe('cross-origin');
    expect(res.headers.get('vary')).toBe('Referer');
    expect(res.headers.get('x-cg-search-photo')).toBeNull();
  });

  it('the note alone does nothing: the pipeline checks the request itself', async () => {
    for (const referer of [undefined, 'https://evil.test/', `${PUBLIC_ORIGIN}/`]) {
      const res = await call(noted, `${MEDIA_ORIGIN}/media/abc`, {
        init: referer ? { headers: { referer } } : {},
      });
      expect(corp(res), referer).toBe('same-site');
      expect(res.headers.get('vary')).toBeNull();
      expect(res.headers.get('x-cg-search-photo')).toBeNull();
    }
  });

  it('the Referer alone does nothing either, and a page can’t be relaxed', async () => {
    const plain = async () => new Response('x', { headers: { 'content-type': 'text/plain' } });
    expect(
      corp(await call(plain, `${MEDIA_ORIGIN}/media/abc`, { init: { headers: google } })),
    ).toBe('same-site');
    expect(corp(await call(noted, `${PUBLIC_ORIGIN}/about`, { init: { headers: google } }))).toBe(
      'same-origin',
    );
  });
});

describe('servePublicMedia for a search result page (D-218)', () => {
  /** A public item with one photo and one video file, really in the bucket. */
  async function files() {
    const item = await createItem(testEnv.DB, { title: 'Shown in results' }, ACTOR);
    const cat = await insertCategory('Results', `results-${randomKey()}`);
    await setItemCategories(testEnv.DB, item.id, [cat], ACTOR);
    const media = await insertMedia(item.id);
    await setItemStatus(testEnv.DB, item.id, 'public', ACTOR);
    const keys = { image: randomKey(), video: randomKey(), captions: randomKey() };
    const formats = { image: 'image/webp', video: 'video/mp4', captions: 'text/vtt' } as const;
    for (const role of ['image', 'video', 'captions'] as const) {
      await testEnv.DB.prepare(
        `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
         VALUES (?, ?, ?, 1, 1, ?, 5)`,
      )
        .bind(keys[role], media, role, formats[role])
        .run();
      await testEnv.MEDIA_PUBLIC.put(keys[role], 'bytes');
    }
    return { item, keys };
  }

  it('gives photos, refuses videos and captions, and hides what isn’t public', async () => {
    const { item, keys } = await files();
    const ask = (key: string) =>
      servePublicMedia(
        testEnv.DB,
        testEnv.MEDIA_PUBLIC,
        key,
        new Request(`${MEDIA_ORIGIN}/media/${key}`),
        null,
        true,
      );
    expect((await ask(keys.image))?.status).toBe(200);
    expect((await ask(keys.video))?.status).toBe(403);
    expect((await ask(keys.captions))?.status).toBe(403);
    expect(await ask(randomKey())).toBeNull();
    await setItemStatus(testEnv.DB, item.id, 'private', ACTOR);
    for (const key of Object.values(keys)) expect(await ask(key)).toBeNull();
    await setItemStatus(testEnv.DB, item.id, 'public', ACTOR);
    await testEnv.DB.prepare('UPDATE items SET deleted_at = ? WHERE id = ?')
      .bind(new Date().toISOString(), item.id)
      .run();
    for (const key of Object.values(keys)) expect(await ask(key)).toBeNull();
  });

  it('a photo a Google request put in the edge cache is stored plain, and served plain', async () => {
    const { keys } = await files();
    const cache = await freshCache();
    resetPublicVersionForTests();
    const url = `${MEDIA_ORIGIN}/media/${keys.image}`;
    const cachingEnv = publicEnv({ MEDIA_ORIGIN, EDGE_CACHE_SECONDS: '3600' });
    // The media route's own steps, against the real cache.
    const route = async (req: Request): Promise<Response> => {
      const search = fromSearchResults(req);
      const edge = edgeCacheFor(3600, (p) => void waits.push(p), cache, knownPublicVersion());
      const file = await servePublicMedia(
        testEnv.DB,
        testEnv.MEDIA_PUBLIC,
        keys.image,
        req,
        edge,
        search,
      );
      if (!file) return new Response(null, { status: 404 });
      const out = new Response(file.body, file);
      if (search) out.headers.set(SEARCH_PHOTO_HEADER, '1');
      return out;
    };
    const waits: Array<Promise<unknown>> = [];
    const put = vi.spyOn(cache, 'put');
    const ask = async (referer?: string) => {
      const res = await call(route, url, {
        env: cachingEnv,
        cache,
        init: referer ? { headers: { referer } } : {},
      });
      expect(await res.text()).toBe('bytes');
      await Promise.all(waits);
      return res;
    };
    expect(corpOf(await ask('https://www.google.de/'))).toBe('cross-origin');
    // Stored: the file's own headers, nothing of the exception.
    const stored = put.mock.calls.map(([, r]) => r.headers);
    expect(stored.length).toBeGreaterThan(0);
    for (const h of stored) {
      expect(h.get('cross-origin-resource-policy')).toBeNull();
      expect(h.get('x-cg-search-photo')).toBeNull();
      expect(h.get('vary')).toBeNull();
    }
    const get = vi.spyOn(testEnv.MEDIA_PUBLIC, 'get');
    const after = await ask();
    expect(get).not.toHaveBeenCalled(); // it came from the cache
    expect(corpOf(after)).toBe('same-site');
    expect(after.headers.get('vary')).toBeNull();
    expect(corpOf(await ask('https://www.bing.com/'))).toBe('cross-origin');
    get.mockRestore();
  });
});
const corpOf = (r: Response) => r.headers.get('cross-origin-resource-policy');

describe('edge caching of pages (M7 step 5)', () => {
  const cachingEnv = publicEnv({ EDGE_CACHE_SECONDS: '3600' });
  beforeEach(() => resetPublicVersionForTests());
  const page = (headers: Record<string, string> = {}) =>
    vi.fn(
      async () =>
        new Response('<p>page</p>', { headers: { 'content-type': 'text/html', ...headers } }),
    );

  it('serves a stored page from the cache, through the full pipeline', async () => {
    const cache = await freshCache();
    const app = page();
    const first = await call(app, `${PUBLIC_ORIGIN}/item/x?in=books`, { env: cachingEnv, cache });
    expect(await first.text()).toBe('<p>page</p>');
    const second = await call(app, `${PUBLIC_ORIGIN}/item/x?in=books`, { env: cachingEnv, cache });
    expect(await second.text()).toBe('<p>page</p>');
    expect(app).toHaveBeenCalledOnce();
    // Security headers come fresh; the cache's own notes never leave.
    expect(second.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(second.headers.get(EDGE_STORED_HEADER)).toBeNull();
    expect(second.headers.get(EDGE_CC_HEADER)).toBeNull();
    expect(second.headers.get('cache-control')).toBeNull();
    // Another address is another copy.
    await call(app, `${PUBLIC_ORIGIN}/item/x`, { env: cachingEnv, cache });
    expect(app).toHaveBeenCalledTimes(2);
  });

  it('gives back the page’s own Cache-Control', async () => {
    const cache = await freshCache();
    const app = page({ 'cache-control': 'public, max-age=3600' });
    await call(app, `${PUBLIC_ORIGIN}/robots.txt`, { env: cachingEnv, cache });
    const hit = await call(app, `${PUBLIC_ORIGIN}/robots.txt`, { env: cachingEnv, cache });
    expect(app).toHaveBeenCalledOnce();
    expect(hit.headers.get('cache-control')).toBe('public, max-age=3600');
  });

  it.each([
    ['a refusal (x-cg-rule)', { [RULE_HEADER]: 'limit:search' }, 200],
    ['a cookie', { 'set-cookie': 'a=1' }, 200],
    ['no-store', { 'cache-control': 'no-store' }, 200],
    ['private', { 'cache-control': 'private, max-age=60' }, 200],
    ['a server error', {}, 500],
    ['a redirect', { location: '/item/y' }, 301],
  ])('never stores %s', async (_label, headers, status) => {
    const cache = await freshCache();
    const app = vi.fn(
      async () =>
        new Response('x', { status, headers: new Headers(headers as Record<string, string>) }),
    );
    for (let i = 0; i < 2; i++) {
      const res = await call(app, `${PUBLIC_ORIGIN}/item/x`, { env: cachingEnv, cache });
      expect(res.headers.get(RULE_HEADER)).toBeNull();
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    // Rendered twice (never from a copy); a server error also asks the app
    // for the busy page each time (I-2), which isn't counted here.
    const renders = app.mock.calls.filter(
      (c) => new URL((c as unknown as [Request])[0].url).pathname !== '/busy',
    );
    expect(renders).toHaveLength(2);
    expect(await cache.match(`${PUBLIC_ORIGIN}/item/x`)).toBeUndefined();
  });

  it('stores a 404 of a cacheable address (Train 8)', async () => {
    const cache = await freshCache();
    const app = vi.fn(async () => new Response('<p>gone</p>', { status: 404 }));
    await call(app, `${PUBLIC_ORIGIN}/item/missing`, { env: cachingEnv, cache });
    const again = await call(app, `${PUBLIC_ORIGIN}/item/missing`, { env: cachingEnv, cache });
    expect(again.status).toBe(404);
    expect(await again.text()).toBe('<p>gone</p>');
    expect(app).toHaveBeenCalledOnce();
  });

  it('serves HEAD from the GET copy, and a HEAD miss renders a GET it stores (Train 8)', async () => {
    const cache = await freshCache();
    const app = page();
    const head = await call(app, `${PUBLIC_ORIGIN}/item/h`, {
      env: cachingEnv,
      cache,
      init: { method: 'HEAD' },
    });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    expect((app.mock.calls[0] as unknown as [Request])[0].method).toBe('GET');
    const get = await call(app, `${PUBLIC_ORIGIN}/item/h`, { env: cachingEnv, cache });
    expect(await get.text()).toBe('<p>page</p>');
    await call(app, `${PUBLIC_ORIGIN}/item/h`, {
      env: cachingEnv,
      cache,
      init: { method: 'HEAD' },
    });
    expect(app).toHaveBeenCalledOnce();
  });

  it('keeps live: pages off the allowlist, and everything when caching is off', async () => {
    expect(pageCacheable('/search')).toBe(false);
    // Train 8: feed fragments, embeds and the sitemap are kept (a search's feed is not: cache-keys.ts).
    expect(pageCacheable('/feed')).toBe(true);
    expect(pageCacheable('/embed/item/x')).toBe(true);
    expect(pageCacheable('/sitemap.xml')).toBe(true);
    expect(pageCacheable('/shuffle/abc')).toBe(false);
    expect(pageCacheable('/contact')).toBe(false);
    expect(pageCacheable('/like')).toBe(false);
    expect(pageCacheable('/media/abc')).toBe(false);
    // A redirect, never stored anyway (D-NEW-P-1).
    expect(pageCacheable('/items')).toBe(false);
    expect(pageCacheable('/item/x')).toBe(true);
    // The RSS feed (D-NEW-P-2), like a page.
    expect(pageCacheable('/rss.xml')).toBe(true);
    const cache = await freshCache();
    for (const [url, env, method] of [
      [`${PUBLIC_ORIGIN}/search?q=iron`, cachingEnv, 'GET'],
      [`${PUBLIC_ORIGIN}/feed?q=iron&offset=2`, cachingEnv, 'GET'],
      [`${PUBLIC_ORIGIN}/item/x`, publicEnv(), 'GET'],
    ] as const) {
      const app = page();
      await call(app, url, { env, cache, init: { method } });
      await call(app, url, { env, cache, init: { method } });
      expect(app, `${method} ${url}`).toHaveBeenCalledTimes(2);
    }
  });

  it('serves live when the cache fails', async () => {
    const broken = {
      match: () => Promise.reject(new Error('down')),
      put: () => Promise.reject(new Error('down')),
      delete: () => Promise.reject(new Error('down')),
    } as unknown as Cache;
    const app = page();
    const res = await call(app, `${PUBLIC_ORIGIN}/item/x`, { env: cachingEnv, cache: broken });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('<p>page</p>');
  });

  it('never serves a copy older than the ceiling, whatever the cache keeps', async () => {
    const cache = await freshCache();
    let now = 1_000_000;
    const pending: Promise<unknown>[] = [];
    const edge: EdgeCache = {
      cache,
      ttl: 3600,
      waitUntil: (p) => pending.push(p),
      now: () => now,
      version: '7',
    };
    const url = new URL(`${PUBLIC_ORIGIN}/item/old`);
    const v1: SharedAnswer = {
      status: 200,
      headers: [['content-type', 'text/html']],
      body: await new Response('v1').arrayBuffer(),
    };
    storePage(edge, url, v1);
    await Promise.all(pending);
    now += 3_600_000;
    expect(await (await cachedPage(edge, url))?.text()).toBe('v1');
    now += 1;
    expect(await cachedPage(edge, url)).toBeNull();
    // A copy without our note (not ours) is never served either.
    await cache.put(
      `${PUBLIC_ORIGIN}/.cg-cache/v/7/page/item/old`,
      new Response('stranger', { headers: { 'cache-control': 'max-age=60' } }),
    );
    expect(await cachedPage(edge, url)).toBeNull();
    // Nor under another counter value.
    now -= 1;
    expect(await cachedPage({ ...edge, version: '8' }, url)).toBeNull();
  });
});

describe('edge caching of media files (M7 review)', () => {
  const body = (text: string) => new Response(text).body as ReadableStream;
  const fileHeaders = () => new Headers({ 'content-type': 'image/webp', 'content-length': '2' });

  it('keys a file on its host and path: an added query is the same file, not a new copy', async () => {
    const cache = await freshCache();
    const pending: Promise<unknown>[] = [];
    const edge: EdgeCache = { cache, ttl: 60, waitUntil: (p) => pending.push(p), version: '1' };
    storeFile(edge, new Request(`${MEDIA_ORIGIN}/media/k1?bust=1`), body('v1'), fileHeaders());
    await Promise.all(pending);
    for (const q of ['', '?bust=1', '?bust=2']) {
      const hit = await cachedFile(edge, new Request(`${MEDIA_ORIGIN}/media/k1${q}`));
      expect(await hit?.text(), q).toBe('v1');
    }
  });

  it('never serves stored bytes older than the ceiling, ranges included (Train 8)', async () => {
    const cache = await freshCache();
    const pending: Promise<unknown>[] = [];
    let now = 1_000_000;
    const edge: EdgeCache = {
      cache,
      ttl: 3600,
      waitUntil: (p) => pending.push(p),
      version: '1',
      now: () => now,
    };
    storeFile(edge, new Request(`${MEDIA_ORIGIN}/media/k9`), body('v1'), fileHeaders());
    await Promise.all(pending);
    const whole = await cachedFile(edge, new Request(`${MEDIA_ORIGIN}/media/k9`));
    expect(await whole?.text()).toBe('v1');
    // The note stays inside: it never reaches a visitor.
    expect(whole?.headers.get(EDGE_STORED_HEADER)).toBeNull();
    const part = await cachedFile(
      edge,
      new Request(`${MEDIA_ORIGIN}/media/k9`, { headers: { range: 'bytes=0-0' } }),
    );
    expect(part?.status).toBe(206);
    expect(await part?.text()).toBe('v');
    now += 3_600_001;
    expect(await cachedFile(edge, new Request(`${MEDIA_ORIGIN}/media/k9`))).toBeNull();
    expect(
      await cachedFile(
        edge,
        new Request(`${MEDIA_ORIGIN}/media/k9`, { headers: { range: 'bytes=0-0' } }),
      ),
    ).toBeNull();
    // A copy without our note (not ours) is never served.
    await cache.put(`${MEDIA_ORIGIN}/media/k10`, new Response('x'));
    expect(await cachedFile(edge, new Request(`${MEDIA_ORIGIN}/media/k10`))).toBeNull();
  });

  it('stores one copy of a file at a time per instance', async () => {
    const cache = await freshCache();
    const pending: Promise<unknown>[] = [];
    const edge: EdgeCache = { cache, ttl: 60, waitUntil: (p) => pending.push(p), version: '1' };
    const put = vi.spyOn(cache, 'put');
    storeFile(edge, new Request(`${MEDIA_ORIGIN}/media/k2`), body('v1'), fileHeaders());
    storeFile(edge, new Request(`${MEDIA_ORIGIN}/media/k2?x=1`), body('v2'), fileHeaders());
    await Promise.all(pending);
    expect(put).toHaveBeenCalledOnce();
    // Once the first is stored, the file may be stored again (a later miss).
    storeFile(edge, new Request(`${MEDIA_ORIGIN}/media/k2`), body('v3'), fileHeaders());
    await Promise.all(pending);
    expect(put).toHaveBeenCalledTimes(2);
  });
});
