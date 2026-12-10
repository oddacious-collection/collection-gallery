/**
 * M7 steps 4 and 5 in the public pipeline: media on its own host (D-66 (7),
 * ABU-03, MED-11) and edge caching through the Cache API (D-45, D-113 (6)).
 * The real Cache API of the test runtime is used, one cache per test.
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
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
import { cachedFile, storeFile } from '../src/public/edge-cache.ts';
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
  const res = await createPublicPipeline(app, { cache: () => cache })(
    new Request(url, init),
    env,
    ctx,
  );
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
    expect(parse({ EDGE_CACHE_SECONDS: 61 })).toBe(false);
    expect(parse({ EDGE_CACHE_SECONDS: 'soon' })).toBe(false);
    expect(
      loadConfig(PublicConfigSchema, publicEnv({ EDGE_CACHE_SECONDS: '30' })).EDGE_CACHE_SECONDS,
    ).toBe(30);
  });
});

describe('edge caching of pages (M7 step 5)', () => {
  const cachingEnv = publicEnv({ EDGE_CACHE_SECONDS: '60' });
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
    ['a not-found answer', {}, 404],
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
    expect(app).toHaveBeenCalledTimes(2);
    expect(await cache.match(`${PUBLIC_ORIGIN}/item/x`)).toBeUndefined();
  });

  it('keeps live: pages off the allowlist, HEAD, and everything when caching is off', async () => {
    expect(pageCacheable('/search')).toBe(false);
    expect(pageCacheable('/feed')).toBe(false);
    expect(pageCacheable('/embed/item/x')).toBe(false);
    expect(pageCacheable('/shuffle/abc')).toBe(false);
    expect(pageCacheable('/contact')).toBe(false);
    expect(pageCacheable('/like')).toBe(false);
    expect(pageCacheable('/media/abc')).toBe(false);
    // A redirect, never stored anyway (D-NEW-P-1).
    expect(pageCacheable('/items')).toBe(false);
    expect(pageCacheable('/item/x')).toBe(true);
    // The RSS feed (D-NEW-P-2), like a page: at most 60 s.
    expect(pageCacheable('/rss.xml')).toBe(true);
    const cache = await freshCache();
    for (const [url, env, method] of [
      [`${PUBLIC_ORIGIN}/search?q=iron`, cachingEnv, 'GET'],
      [`${PUBLIC_ORIGIN}/item/x`, cachingEnv, 'HEAD'],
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

  it('never serves a copy older than the ttl, whatever the cache keeps', async () => {
    const cache = await freshCache();
    let now = 1_000_000;
    const pending: Promise<unknown>[] = [];
    const edge: EdgeCache = { cache, ttl: 60, waitUntil: (p) => pending.push(p), now: () => now };
    const req = new Request(`${PUBLIC_ORIGIN}/item/old`);
    storePage(edge, req, new Response('v1', { headers: { 'content-type': 'text/html' } }), '');
    await Promise.all(pending);
    now += 60_000;
    expect(await (await cachedPage(edge, req))?.text()).toBe('v1');
    now += 1;
    expect(await cachedPage(edge, req)).toBeNull();
    // A copy without our note (not ours) is never served either.
    await cache.put(
      req.url,
      new Response('stranger', { headers: { 'cache-control': 'max-age=60' } }),
    );
    expect(await cachedPage(edge, req)).toBeNull();
  });
});

describe('edge caching of media files (M7 review)', () => {
  const body = (text: string) => new Response(text).body as ReadableStream;
  const fileHeaders = () => new Headers({ 'content-type': 'image/webp', 'content-length': '2' });

  it('keys a file on its host and path: an added query is the same file, not a new copy', async () => {
    const cache = await freshCache();
    const pending: Promise<unknown>[] = [];
    const edge: EdgeCache = { cache, ttl: 60, waitUntil: (p) => pending.push(p) };
    storeFile(edge, new Request(`${MEDIA_ORIGIN}/media/k1?bust=1`), body('v1'), fileHeaders());
    await Promise.all(pending);
    for (const q of ['', '?bust=1', '?bust=2']) {
      const hit = await cachedFile(edge, new Request(`${MEDIA_ORIGIN}/media/k1${q}`));
      expect(await hit?.text(), q).toBe('v1');
    }
  });

  it('stores one copy of a file at a time per instance', async () => {
    const cache = await freshCache();
    const pending: Promise<unknown>[] = [];
    const edge: EdgeCache = { cache, ttl: 60, waitUntil: (p) => pending.push(p) };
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
