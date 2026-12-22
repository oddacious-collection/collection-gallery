/**
 * The owner's "don't count me" cookie (D-211): set only by the admin, only
 * after Access has verified the sign-in; the public site only skips counting
 * when it is there. It never changes an answer, never splits or bypasses the
 * edge cache, and no public or media answer ever sets a cookie.
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CSRF_HEADER, createAdminPipeline } from '../src/admin/index.ts';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { noCountCookie } from '../src/admin/no-count.ts';
import { ADMIN_PHOTO_CACHE_CONTROL } from '../src/headers.ts';
import { isUncounted } from '../src/no-count.ts';
import {
  dayOf,
  resetAnalyticsBatchForTests,
  setAnalyticsFlushDelayForTests,
} from '../src/public/analytics.ts';
import { createPublicPipeline, resetPublicVersionForTests } from '../src/public/index.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';
import {
  ADMIN_ORIGIN,
  PUBLIC_ORIGIN,
  adminEnv,
  createIssuer,
  publicEnv,
  type TestIssuer,
} from './helpers.ts';

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
/** The public app's own routes (by glob: its types aren't part of this package). */
const ROUTES = import.meta.glob('../../../apps/public/src/pages/{beacon,like}.ts') as Record<
  string,
  () => Promise<{ POST(context: { request: Request; url: URL }): Promise<Response> }>
>;
const route = async (name: 'beacon' | 'like') => {
  const load = ROUTES[`../../../apps/public/src/pages/${name}.ts`];
  if (!load) throw new Error(`no route ${name}`);
  return load();
};
/** The tests' environments call themselves staging. */
const MINE = '__Secure-cg_nocount_staging=1';

describe('the admin sets it (SEC-08)', () => {
  let issuer: TestIssuer;
  beforeAll(async () => {
    issuer = await createIssuer();
  });
  const page = () =>
    new Response('<p>admin</p>', { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const send = async (
    app: () => Response,
    init: RequestInit & { token?: string | null; env?: Record<string, unknown> } = {},
  ) => {
    const headers = new Headers(init.headers);
    if (init.token !== null)
      headers.set('Cf-Access-Jwt-Assertion', init.token ?? (await issuer.sign()));
    return createAdminPipeline(async () => app(), { keys: issuer.keys })(
      new Request(`${ADMIN_ORIGIN}/`, { ...init, headers }),
      init.env ?? adminEnv(),
      createExecutionContext(),
    );
  };

  it('on a page, once Access has verified the sign-in: one fixed value, nothing about who', async () => {
    const res = await send(page);
    expect(res.headers.getSetCookie()).toEqual([
      '__Secure-cg_nocount_staging=1; Domain=example.test; Path=/; Max-Age=34560000; Secure; HttpOnly; SameSite=Lax',
    ]);
  });

  it("never without a verified sign-in, nor on someone else's", async () => {
    for (const token of [null, 'a.b.c', await issuer.sign({ email: 'intruder@example.test' })]) {
      const res = await send(page, { token });
      expect(res.status).toBe(403);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
    const misconfigured = await send(page, { env: adminEnv({ ADMIN_EMAIL: undefined }) });
    expect(misconfigured.status).toBe(500);
    expect(misconfigured.headers.getSetCookie()).toEqual([]);
  });

  it('not on photos, data, refusals or errors; and the app still can’t set a cookie', async () => {
    const others: Array<() => Response> = [
      () =>
        new Response('jpeg', {
          headers: { 'content-type': 'image/jpeg', 'cache-control': ADMIN_PHOTO_CACHE_CONTROL },
        }),
      () => Response.json({ ok: true }),
      () => new Response('no', { status: 404, headers: { 'content-type': 'text/html' } }),
      () => {
        throw new Error('boom');
      },
    ];
    for (const app of others) expect((await send(app)).headers.getSetCookie()).toEqual([]);
    const csrf = await send(page, { method: 'POST', headers: { [CSRF_HEADER]: '1' } });
    expect(csrf.status).toBe(403);
    expect(csrf.headers.getSetCookie()).toEqual([]);
    const sneaky = await send(() => {
      const r = page();
      r.headers.append('Set-Cookie', 'session=1; Path=/');
      return r;
    });
    expect(sneaky.headers.getSetCookie()).toHaveLength(1);
    expect(sneaky.headers.getSetCookie()[0]).toMatch(/^__Secure-cg_nocount_staging=1;/);
  });

  it('covers both hosts, with its own name per environment', () => {
    expect(
      noCountCookie({
        ENVIRONMENT: 'production',
        ADMIN_ORIGIN: 'https://admin.example.org',
        PUBLIC_ORIGIN: 'https://example.org',
      }),
    ).toMatch(/^__Secure-cg_nocount=1; Domain=example\.org; Path=\/; /);
    // Staging: two hosts side by side (D-21).
    expect(
      noCountCookie({
        ENVIRONMENT: 'staging',
        ADMIN_ORIGIN: 'https://cg-admin-staging.account.workers.dev',
        PUBLIC_ORIGIN: 'https://cg-public-staging.account.workers.dev',
      }),
    ).toMatch(/^__Secure-cg_nocount_staging=1; Domain=account\.workers\.dev; Path=\/; /);
    // Local: one host, two ports, no HTTPS.
    expect(
      noCountCookie({
        ENVIRONMENT: 'local',
        ADMIN_ORIGIN: 'http://localhost:4322',
        PUBLIC_ORIGIN: 'http://localhost:4321',
      }),
    ).toBe('cg_nocount_local=1; Path=/; Max-Age=34560000; HttpOnly; SameSite=Lax');
    // Nothing in common: this host only, never a wider guess.
    expect(
      noCountCookie({
        ENVIRONMENT: 'production',
        ADMIN_ORIGIN: 'https://admin.example.org',
        PUBLIC_ORIGIN: 'https://example.net',
      }),
    ).not.toContain('Domain');
  });
});

describe('the public site only skips counting', () => {
  const nav = (path: string, cookie?: string) =>
    new Request(`${PUBLIC_ORIGIN}${path}`, {
      headers: {
        'user-agent': SAFARI,
        'sec-fetch-mode': 'navigate',
        ...(cookie ? { cookie } : {}),
      },
    });

  it('reads exactly its own name and value', () => {
    const ask = (cookie: string | undefined, e: 'staging' | 'production' = 'staging') =>
      isUncounted(nav('/', cookie), e);
    expect(ask(MINE)).toBe(true);
    expect(ask(`cf_clearance=x; ${MINE}; other=2`)).toBe(true);
    expect(ask('__Secure-cg_nocount=1', 'production')).toBe(true);
    for (const other of [
      undefined,
      '__Secure-cg_nocount=1',
      '__Secure-cg_nocount_staging=0',
      '__Secure-cg_nocount_staging=11',
      'x__Secure-cg_nocount_staging=1',
      'cg_nocount_staging=1',
      'note="__Secure-cg_nocount_staging=1"',
    ])
      expect(ask(other)).toBe(false);
    expect(ask(MINE, 'production')).toBe(false);
  });

  beforeEach(() => {
    resetAnalyticsBatchForTests();
    setAnalyticsFlushDelayForTests(0);
    resetPublicVersionForTests();
  });

  const sum = async (where: string) =>
    (
      await env.DB.prepare(
        `SELECT coalesce(sum(count), 0) AS n FROM analytics_daily WHERE date = ? AND ${where}`,
      )
        .bind(dayOf(new Date()))
        .first<{ n: number }>()
    )?.n ?? 0;

  it('feature use: counted without it, not with it', async () => {
    const pipeline = createPublicPipeline(async () => new Response('ok'), {
      analytics: () => ({
        db: env.DB,
        limiter: { limit: () => Promise.resolve({ success: true }) },
      }),
    });
    const go = async (cookie?: string) => {
      const ctx = createExecutionContext();
      const res = await pipeline(nav('/slideshow', cookie), publicEnv(), ctx);
      await waitOnExecutionContext(ctx);
      expect(res.headers.getSetCookie()).toEqual([]);
    };
    const before = await sum("metric = 'slideshow'");
    await go(MINE);
    expect(await sum("metric = 'slideshow'")).toBe(before);
    await go();
    await go('__Secure-cg_nocount=1'); // production's cookie means nothing here
    expect(await sum("metric = 'slideshow'")).toBe(before + 2);
  });

  it('the page is byte for byte the same, from the same kept copy, headers included', async () => {
    const cache = await caches.open(`no-count-${Date.now()}`);
    let renders = 0;
    const pipeline = createPublicPipeline(
      async () => {
        renders++;
        return new Response('<p>the page</p>', { headers: { 'content-type': 'text/html' } });
      },
      { cache: () => cache, publicVersion: () => ({ db: env.DB }) },
    );
    const go = async (cookie?: string) => {
      const ctx = createExecutionContext();
      const res = await pipeline(
        nav('/about', cookie),
        publicEnv({ EDGE_CACHE_SECONDS: '3600' }),
        ctx,
      );
      const out = { status: res.status, headers: [...res.headers], body: await res.text() };
      await waitOnExecutionContext(ctx);
      return out;
    };
    await go(MINE);
    const [withIt, without] = [await go(MINE), await go()];
    expect(withIt).toEqual(without);
    expect(withIt.headers.map(([name]) => name)).not.toContain('set-cookie');
    expect(withIt.headers.find(([name]) => name === 'vary')?.[1] ?? '').not.toMatch(/cookie/i);
    // Neither splits nor bypasses the cache: one render for all three.
    expect(renders).toBe(1);
  });

  it('beacons: the same empty answer; views and visits counted only without it. Likes always count', async () => {
    // The routes themselves, with stand-ins for the limiters.
    const yes = { limit: () => Promise.resolve({ success: true }) };
    const allowing = { check: () => Promise.resolve({ ok: true }) };
    Object.assign(env, {
      ENVIRONMENT: 'staging',
      BEACON_LIMITER: yes,
      LIKE_CHECK_LIMITER: yes,
      VISITOR_LIMITER: { getByName: () => allowing },
    });
    const row = await createItem(env.DB, { title: 'No count thing' }, ACTOR);
    await setItemCategories(env.DB, row.id, [await insertCategory('NC', 'nc')], ACTOR);
    await insertMedia(row.id);
    await setItemStatus(env.DB, row.id, 'public', ACTOR);

    const beacon = await route('beacon');
    const body = `k=b&r=example.org&s=${row.slug}`;
    const send = async (cookie?: string) => {
      const request = new Request(`${PUBLIC_ORIGIN}/beacon`, {
        method: 'POST',
        body,
        headers: {
          'user-agent': SAFARI,
          'sec-fetch-site': 'same-origin',
          'content-type': 'application/x-www-form-urlencoded',
          'content-length': String(body.length),
          ...(cookie ? { cookie } : {}),
        },
      });
      const res = await beacon.POST({ request, url: new URL(request.url) });
      await new Promise((r) => setTimeout(r, 50));
      return { status: res.status, headers: [...res.headers], body: await res.text() };
    };
    const views = () => sum(`metric = 'view' AND item_id = '${row.id}'`);
    const visits = () => sum("metric = 'visit' AND referrer_host = 'example.org'");
    const mine = await send(MINE);
    expect([await views(), await visits()]).toEqual([0, 0]);
    const theirs = await send();
    expect([await views(), await visits()]).toEqual([1, 1]);
    expect(mine).toEqual(theirs);
    expect(mine.status).toBe(204);

    // A like is a deliberate press: the owner's counts too.
    const like = await route('like');
    const res = await like.POST({
      request: new Request(`${PUBLIC_ORIGIN}/like`, {
        method: 'POST',
        body: `s=${row.slug}`,
        headers: { 'user-agent': SAFARI, 'sec-fetch-site': 'same-origin', cookie: MINE },
      }),
      url: new URL(`${PUBLIC_ORIGIN}/like`),
    });
    expect(res.status).toBe(200);
    expect(await sum(`metric = 'like' AND item_id = '${row.id}'`)).toBe(1);
  });
});

/**
 * The counts made inside pages can't run here (Astro), so this reads the
 * source: every file of the public app that counts asks first, and nothing
 * else in it knows the cookie. Likes are the deliberate exception.
 */
describe('every place that counts asks first', () => {
  const APP = import.meta.glob('../../../apps/public/src/**/*.{ts,astro}', {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>;
  const files = (re: RegExp) =>
    Object.entries(APP)
      .filter(([, source]) => re.test(source))
      .map(([path]) => path.replace('../../../apps/public/src/', ''))
      .sort();

  it('beacon, search and contact; not likes', () => {
    const counting = files(
      /\b(count|queueCounts|queueView|queueVisit|recordView|recordVisit|recordSearchMiss|recordRequest)\(/,
    );
    expect(counting).toEqual(['pages/beacon.ts', 'pages/contact.astro', 'pages/search.astro']);
    expect(files(/\bisUncounted\(/)).toEqual(counting);
    expect(files(/cg_nocount/)).toEqual([]);
    expect(files(/\blikeItem\(/)).toEqual(['pages/like.ts']);
  });
});
