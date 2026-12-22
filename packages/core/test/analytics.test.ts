/**
 * Visitor statistics (M6 step 3; ANL-01, 02, 04, D-106): daily counts only,
 * hidden items never counted, junk can't grow the tables without bound,
 * visitor text deleted after 90 days and never exported, bots left out.
 */
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import { purgeOldVisitorText } from '../src/admin/analytics.ts';
import { exportableTables } from '../src/backup/export.ts';
import {
  MAX_DISTINCT_PER_DAY,
  OTHER,
  dayOf,
  featureUse,
  isLikelyBot,
  recordRequest,
  recordSearchMiss,
  recordView,
  recordVisit,
  referrerHostOf,
  resetAnalyticsBatchForTests,
  searchTerm,
  setAnalyticsFlushDelayForTests,
  whereFrom,
} from '../src/public/analytics.ts';
import { createPublicPipeline } from '../src/public/index.ts';
import { SURPRISE_HEADER } from '../src/public/shuffle.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';
import { noCountCookieName } from '../src/no-count.ts';
import { PUBLIC_ORIGIN, publicEnv } from './helpers.ts';

const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const CHROME =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

const where = { country: 'NZ', region: 'Wellington' };

beforeEach(() => {
  resetAnalyticsBatchForTests();
  // Each call's counts written at once, unless a test wants the batch's wait.
  setAnalyticsFlushDelayForTests(0);
});

/** One name fewer than the most kept in a day: `site0.example`, `site1.example`, … */
const upTo = (name: string, end = '') =>
  Array.from({ length: MAX_DISTINCT_PER_DAY - 1 }, (_, i) => `${name}${i}${end}`);

async function item(title: string, publish: boolean) {
  const row = await createItem(env.DB, { title }, ACTOR);
  const cat = await insertCategory('Cat', `cat-${row.id.toLowerCase()}`);
  await setItemCategories(env.DB, row.id, [cat], ACTOR);
  await insertMedia(row.id);
  if (publish) await setItemStatus(env.DB, row.id, 'public', ACTOR);
  return row;
}

const nav = (path: string, ua = SAFARI, extra: Record<string, string> = {}) =>
  new Request(`${PUBLIC_ORIGIN}${path}`, {
    headers: { 'user-agent': ua, 'sec-fetch-mode': 'navigate', ...extra },
  });

describe('views (ANL-01)', () => {
  it('counts a public item by day, country and region; hidden and unknown items count nothing', async () => {
    const shown = await item('Shown thing', true);
    const hidden = await item('Hidden thing', false);
    const day = new Date('2031-01-02T10:00:00Z');
    await recordView(env.DB, shown.slug, where, day);
    await recordView(env.DB, shown.slug, where, day);
    await recordView(env.DB, hidden.slug, where, day);
    await recordView(env.DB, 'no-such-item', where, day);
    await recordView(env.DB, '../../etc', where, day);
    const { results } = await env.DB.prepare(
      "SELECT item_id, country, region, count FROM analytics_daily WHERE metric = 'view' AND date = '2031-01-02'",
    ).all();
    expect(results).toEqual([{ item_id: shown.id, country: 'NZ', region: 'Wellington', count: 2 }]);
  });

  it('takes country and region only from Cloudflare, nothing else', () => {
    const r = new Request('https://x.test/', {
      cf: { country: 'NZ', region: 'Wellington', city: 'Wellington', latitude: '-41.2' },
    } as RequestInit);
    expect(whereFrom(r)).toEqual(where);
    expect(whereFrom(new Request('https://x.test/'))).toEqual({ country: '', region: '' });
    const odd = new Request('https://x.test/', {
      cf: { country: '<script>', region: 'x' },
    } as RequestInit);
    expect(whereFrom(odd)).toEqual({ country: '', region: '' });
  });
});

describe('visits and referrers (ANL-04)', () => {
  it('keeps the referring host only, never this site, nothing malformed', () => {
    expect(referrerHostOf('WWW.Google.COM', ['example.test'])).toBe('www.google.com');
    expect(referrerHostOf('', ['example.test'])).toBe('');
    expect(referrerHostOf('example.test', ['example.test'])).toBeNull();
    expect(referrerHostOf('localhost', [])).toBeNull();
    expect(referrerHostOf('evil.test/<script>', [])).toBeNull();
    expect(referrerHostOf('a'.repeat(101) + '.com', [])).toBeNull();
  });

  it(`keeps at most ${MAX_DISTINCT_PER_DAY} different hosts a day; the rest count as "${OTHER}"`, async () => {
    const day = new Date('2031-01-03T10:00:00Z');
    // All but the last place taken, in one write; the real function takes it.
    await env.DB.prepare(
      `INSERT INTO analytics_daily (date, metric, country, region, referrer_host, count)
       SELECT '2031-01-03', 'visit', ?, ?, value, 1 FROM json_each(?)`,
    )
      .bind(where.country, where.region, JSON.stringify(upTo('site', '.example')))
      .run();
    await recordVisit(env.DB, 'last-one.example', where, day);
    expect(await count('analytics_daily', "referrer_host = 'last-one.example'")).toBe(1);
    await recordVisit(env.DB, 'one-too-many.example', where, day);
    await recordVisit(env.DB, 'site0.example', where, day);
    await recordVisit(env.DB, '', where, day);
    const n = (host: string) =>
      count(
        'analytics_daily',
        "metric = 'visit' AND date = '2031-01-03' AND referrer_host = ?",
        host,
      );
    expect(await n('one-too-many.example')).toBe(0);
    expect(await n(OTHER)).toBe(1);
    const row = await env.DB.prepare(
      "SELECT count FROM analytics_daily WHERE metric = 'visit' AND date = '2031-01-03' AND referrer_host = 'site0.example'",
    ).first<{ count: number }>();
    expect(row?.count).toBe(2);
    expect(await n('')).toBe(1);
  });
});

describe('searches that found nothing (D-106)', () => {
  it('keeps the words, tidied and capped, at most a set number a day', async () => {
    expect(searchTerm('  Moon\u0000  ROCK\n ')).toBe('moon rock');
    expect(searchTerm('x'.repeat(500))).toHaveLength(80);
    const day = new Date('2031-01-04T10:00:00Z');
    await recordSearchMiss(env.DB, 'Moon rock', day);
    await recordSearchMiss(env.DB, 'moon  ROCK', day);
    // With "moon rock", all but the last place taken, in one write.
    await env.DB.prepare(
      `INSERT INTO search_misses (date, term, count)
       SELECT '2031-01-04', value, 1 FROM json_each(?)`,
    )
      .bind(JSON.stringify(upTo('w').slice(1)))
      .run();
    await recordSearchMiss(env.DB, 'last one', day);
    expect(await count('search_misses', "term = 'last one'")).toBe(1);
    await recordSearchMiss(env.DB, 'one too many', day);
    const { results } = await env.DB.prepare(
      "SELECT term, count FROM search_misses WHERE date = '2031-01-04' AND term IN ('moon rock', ?)",
    )
      .bind(OTHER)
      .all();
    expect(results).toEqual(
      expect.arrayContaining([
        { term: 'moon rock', count: 2 },
        { term: OTHER, count: 1 },
      ]),
    );
    // The named ones, plus the one "(other)" row.
    expect(await count('search_misses', "date = '2031-01-04'")).toBe(MAX_DISTINCT_PER_DAY + 1);
  });

  it('deletes them after 90 days and never exports them', async () => {
    const old = new Date(Date.now() - 91 * 24 * 3600_000);
    await recordSearchMiss(env.DB, 'ancient', old);
    await recordSearchMiss(env.DB, 'recent');
    expect(await purgeOldVisitorText(env.DB)).toBeGreaterThanOrEqual(1);
    expect(await count('search_misses', "term = 'ancient'")).toBe(0);
    expect(await count('search_misses', "term = 'recent'")).toBe(1);
    const tables = await exportableTables(env.DB);
    expect(tables).not.toContain('search_misses');
    expect(tables).toContain('analytics_daily');
  });
});

const allowAll = { limit: () => Promise.resolve({ success: true }) };

describe('feature use', () => {
  it('reads it from what browsers navigated to', () => {
    const metrics = (r: Request, status = 200) =>
      featureUse(r, status).map((c) => (c.detail ? `${c.metric}:${c.detail}` : c.metric));
    // The slideshow is gone (D-213): its old address counts nothing.
    expect(metrics(nav('/slideshow?i=0'))).toEqual([]);
    expect(metrics(nav('/embed/item/x'))).toEqual(['embed:item']);
    expect(metrics(nav('/contact?item=x&photo=1'))).toEqual(['ask_photo']);
    expect(metrics(nav('/contact'))).toEqual([]);
    expect(metrics(nav('/search?q=moon&tag=rock&sort=oldest'))).toEqual([
      'search',
      'filter:tag',
      'sort:oldest',
    ]);
    expect(metrics(nav('/category/meteorites?from=2020-01&f.weight.min=3'))).toEqual([
      'filter:date',
      'filter:field',
    ]);
    // The home page is the feed of all items (D-NEW-C-1): its Newest / Oldest switch counts.
    expect(metrics(nav('/?sort=oldest'))).toEqual(['sort:oldest']);
    expect(metrics(nav('/'))).toEqual([]);
    // The second page of the same list isn't a new use.
    expect(metrics(nav('/?tag=rock&page=2'))).toEqual([]);
    expect(metrics(nav('/?sort=nonsense'))).toEqual([]);
    // The retired /items only redirects (D-NEW-P-1): the list it lands on counts.
    expect(metrics(nav('/items?sort=oldest'))).toEqual([]);
  });

  it('counts each Surprise me once, where the item is picked, and not when refused', () => {
    const metrics = (r: Request, status: number) => featureUse(r, status).map((c) => c.metric);
    // As the button's script asks (apps/public, scripts/surprise.ts).
    const byScript = (path: string, extra: Record<string, string> = {}, ua = SAFARI) =>
      nav(path, ua, {
        'sec-fetch-mode': 'cors',
        'sec-fetch-site': 'same-origin',
        [SURPRISE_HEADER]: '1',
        ...extra,
      });
    // The whole of one use, either way: /shuffle makes the code, the next step picks.
    for (const [ask, ok] of [
      [byScript, 200],
      [nav, 302],
    ] as const) {
      expect([
        ...metrics(ask('/shuffle'), ok),
        ...metrics(ask('/shuffle/abcd1234?n=1'), ok),
      ]).toEqual(['surprise']);
      // Pressed again on the item it landed on.
      expect(metrics(ask('/shuffle/abcd1234?n=2'), ok)).toEqual(['surprise']);
      // Refused, or not a shuffle.
      expect(metrics(ask('/shuffle/abcd1234?n=3'), 429)).toEqual([]);
      expect(metrics(ask('/shuffle/nonsense'), 404)).toEqual([]);
    }
    // The page the script then opens is not another use.
    expect(metrics(nav('/item/x?shuffle=abcd1234&n=1'), 200)).toEqual([]);
    // Bots, and requests a browser doesn't say came from this site.
    expect(
      metrics(
        byScript('/shuffle/abcd1234?n=1', {}, 'Googlebot/2.1 (+http://www.google.com/bot.html)'),
        200,
      ),
    ).toEqual([]);
    expect(
      metrics(byScript('/shuffle/abcd1234?n=1', { 'sec-fetch-site': 'cross-site' }), 200),
    ).toEqual([]);
    expect(metrics(byScript('/shuffle/abcd1234?n=1', { [SURPRISE_HEADER]: '' }), 200)).toEqual([]);
  });

  it('leaves out fetches, bots, failures and anything but GET', () => {
    const fetchReq = new Request(`${PUBLIC_ORIGIN}/embed/item/x`, {
      headers: { 'user-agent': CHROME, 'sec-fetch-mode': 'cors' },
    });
    expect(featureUse(fetchReq, 200)).toEqual([]);
    expect(
      featureUse(nav('/embed/item/x', 'Googlebot/2.1 (+http://www.google.com/bot.html)'), 200),
    ).toEqual([]);
    expect(featureUse(nav('/embed/item/x'), 404)).toEqual([]);
    expect(
      featureUse(
        new Request(`${PUBLIC_ORIGIN}/embed/item/x`, {
          method: 'HEAD',
          headers: { 'sec-fetch-mode': 'navigate' },
        }),
        200,
      ),
    ).toEqual([]);
  });

  it('tells browsers from bots and tools by their user agent', () => {
    for (const ua of [SAFARI, CHROME]) expect(isLikelyBot(ua)).toBe(false);
    for (const ua of [
      null,
      '',
      'curl/8.5.0',
      'node',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/141.0.0.0 Safari/537.36',
      'python-requests/2.32',
    ])
      expect(isLikelyBot(ua)).toBe(true);
  });

  it('the pipeline counts a Surprise me by the button’s script once, and never the owner’s (D-211)', async () => {
    const pipeline = createPublicPipeline(
      async (req: Request) => Response.json({ location: new URL(req.url).pathname }),
      { analytics: () => ({ db: env.DB, limiter: allowAll }) },
    );
    const day = dayOf(new Date());
    const total = async () =>
      (
        await env.DB.prepare(
          "SELECT coalesce(sum(count), 0) AS n FROM analytics_daily WHERE metric = 'surprise' AND date = ?",
        )
          .bind(day)
          .first<{ n: number }>()
      )?.n ?? 0;
    const press = async (extra: Record<string, string> = {}) => {
      for (const path of ['/shuffle', '/shuffle/abcd1234?n=1']) {
        const ctx = createExecutionContext();
        const script = {
          'sec-fetch-mode': 'cors',
          'sec-fetch-site': 'same-origin',
          [SURPRISE_HEADER]: '1',
          ...extra,
        };
        await pipeline(nav(path, SAFARI, script), publicEnv(), ctx);
        await waitOnExecutionContext(ctx);
      }
    };
    const before = await total();
    await press();
    expect(await total()).toBe(before + 1);
    await press({ cookie: `${noCountCookieName('staging')}=1` });
    expect(await total()).toBe(before + 1);
  });

  it('the pipeline counts after answering, and only the beacon and contact take POST', async () => {
    const pipeline = createPublicPipeline(
      async (req: Request) =>
        new URL(req.url).pathname === '/nowhere'
          ? new Response('not found', { status: 404 })
          : new Response('ok'),
      { analytics: () => ({ db: env.DB, limiter: allowAll }) },
    );
    const day = dayOf(new Date());
    const before = await count('analytics_daily', "metric = 'embed' AND date = ?", day);
    for (const r of [nav('/embed/item/x'), nav('/nowhere?secret=1')]) {
      const ctx = createExecutionContext();
      await pipeline(r, publicEnv(), ctx);
      await waitOnExecutionContext(ctx);
    }
    expect(await count('analytics_daily', "metric = 'embed' AND date = ?", day)).toBe(before + 1);

    const post = (path: string) =>
      pipeline(
        new Request(`${PUBLIC_ORIGIN}${path}`, { method: 'POST' }),
        publicEnv(),
        createExecutionContext(),
      );
    expect((await post('/beacon')).status).toBe(200);
    expect((await post('/items')).status).toBe(405);
  });

  it('a visitor over the counting limit writes nothing; nothing to count asks nothing', async () => {
    const day = dayOf(new Date());
    let asked = 0;
    const no = () => {
      asked++;
      return Promise.resolve(false);
    };
    const before = await count('analytics_daily', "metric = 'embed' AND date = ?", day);
    await recordRequest(env.DB, nav('/embed/item/x'), 200, new Date(), no);
    expect(await count('analytics_daily', "metric = 'embed' AND date = ?", day)).toBe(before);
    expect(asked).toBe(1);
    // A plain page or a 404 with nothing to count never reaches the limit.
    await recordRequest(env.DB, nav('/about'), 200, new Date(), no);
    await recordRequest(env.DB, nav('/no-such-page'), 404, new Date(), no);
    expect(asked).toBe(1);
    // Several counts from one page are written together.
    await recordRequest(env.DB, nav('/search?q=moon&tag=rock&sort=oldest'), 200);
    expect(
      await count('analytics_daily', "metric = 'sort' AND detail = 'oldest' AND date = ?", day),
    ).toBeGreaterThan(0);
  });

  it('records nothing that looks like an IP address', async () => {
    await recordRequest(env.DB, nav('/203.0.113.9'), 404);
    const { results } = await env.DB.prepare('SELECT * FROM analytics_daily').all();
    expect(JSON.stringify(results)).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b/);
  });
});
