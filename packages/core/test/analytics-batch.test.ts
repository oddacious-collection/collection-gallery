/**
 * Train 8 lane C (rec. 3): views, visits and the not-found and feature counts
 * merged in the Worker's memory and written as one D1 batch, each count one
 * upsert statement (a view finds its item by slug inside the statement), and
 * hidden items still never counted.
 */
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createItem, setItemCategories, setItemStatus } from '../src/admin/items.ts';
import {
  ANALYTICS_MAX_PENDING,
  MAX_DISTINCT_PER_DAY,
  OTHER,
  queueCounts,
  queueView,
  queueVisit,
  recordRequest,
  resetAnalyticsBatchForTests,
  setAnalyticsFlushDelayForTests,
} from '../src/public/analytics.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';
import { PUBLIC_ORIGIN } from './helpers.ts';

const where = { country: 'NZ', region: 'Wellington' };
const SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

async function item(title: string, publish: boolean) {
  const row = await createItem(env.DB, { title }, ACTOR);
  const cat = await insertCategory('Cat', `cat-${row.id.toLowerCase()}`);
  await setItemCategories(env.DB, row.id, [cat], ACTOR);
  await insertMedia(row.id);
  if (publish) await setItemStatus(env.DB, row.id, 'public', ACTOR);
  return row;
}

/** The content database, counting the requests made to it. */
function countingDb() {
  const calls = { batches: 0, statements: 0, runs: 0 };
  const db = new Proxy(env.DB, {
    get(target, key) {
      if (key === 'batch') {
        return (statements: D1PreparedStatement[]) => {
          calls.batches++;
          calls.statements += statements.length;
          return target.batch(statements);
        };
      }
      const value = Reflect.get(target, key) as unknown;
      return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
    },
  });
  return { db, calls };
}

const nav = (path: string) =>
  new Request(`${PUBLIC_ORIGIN}${path}`, {
    headers: { 'user-agent': SAFARI, 'sec-fetch-mode': 'navigate' },
  });

const views = (date: string) =>
  env.DB.prepare(
    "SELECT item_id, country, region, count FROM analytics_daily WHERE metric = 'view' AND date = ? ORDER BY item_id, country",
  )
    .bind(date)
    .all()
    .then((r) => r.results);

beforeEach(() => {
  resetAnalyticsBatchForTests();
  setAnalyticsFlushDelayForTests(40);
});

describe('batched counts (Train 8, rec. 3)', () => {
  it("a spike's views, visits and page counts: one D1 batch, merged, hidden items not counted", async () => {
    const shown = await item('Batched shown', true);
    const other = await item('Batched other', true);
    const hidden = await item('Batched hidden', false);
    const { db, calls } = countingDb();
    const day = new Date('2033-05-01T10:00:00Z');
    await Promise.all([
      ...Array.from({ length: 5 }, () => queueView(db, shown.slug, where, day)),
      queueView(db, other.slug, where, day),
      queueView(db, other.slug, { country: 'AU', region: '' }, day),
      queueView(db, hidden.slug, where, day),
      queueView(db, 'no-such-item', where, day),
      queueView(db, '../../etc', where, day),
      queueVisit(db, 'reddit.com', where, day),
      queueVisit(db, 'reddit.com', where, day),
      queueVisit(db, '', where, day),
      recordRequest(db, nav('/contact?item=x&photo=1'), 200, day),
      recordRequest(db, nav('/contact?item=x&photo=1'), 200, day),
      recordRequest(db, nav('/batched-missing'), 404, day),
    ]);
    expect(calls.batches).toBe(1);
    // Merged: one statement per different count (the malformed slug is dropped
    // before; the hidden and unknown ones insert nothing).
    expect(calls.statements).toBe(9);
    // Item IDs are ULIDs: `shown` was made first.
    expect(await views('2033-05-01')).toEqual([
      { item_id: shown.id, country: 'NZ', region: 'Wellington', count: 5 },
      { item_id: other.id, country: 'AU', region: '', count: 1 },
      { item_id: other.id, country: 'NZ', region: 'Wellington', count: 1 },
    ]);
    const { results: visits } = await env.DB.prepare(
      "SELECT referrer_host AS host, count FROM analytics_daily WHERE metric = 'visit' AND date = '2033-05-01' ORDER BY host",
    ).all();
    expect(visits).toEqual([
      { host: '', count: 1 },
      { host: 'reddit.com', count: 2 },
    ]);
    const asked = await env.DB.prepare(
      "SELECT count FROM analytics_daily WHERE metric = 'ask_photo' AND date = '2033-05-01'",
    ).first<{ count: number }>();
    expect(asked?.count).toBe(2);
    const missing = await env.DB.prepare(
      "SELECT count FROM not_found_paths WHERE path = '/batched-missing' AND date = '2033-05-01'",
    ).first<{ count: number }>();
    expect(missing?.count).toBe(1);
  });

  it('adds to counts already written (an upsert, not a replace)', async () => {
    const shown = await item('Batched twice', true);
    const day = new Date('2033-05-02T10:00:00Z');
    await Promise.all([
      queueView(env.DB, shown.slug, where, day),
      queueView(env.DB, shown.slug, where, day),
    ]);
    await queueView(env.DB, shown.slug, where, day);
    expect(await views('2033-05-02')).toEqual([
      { item_id: shown.id, country: 'NZ', region: 'Wellington', count: 3 },
    ]);
  });

  it('a hidden item made public counts from then on; made hidden again, stops', async () => {
    const thing = await item('Batched flip', false);
    const day = new Date('2033-05-03T10:00:00Z');
    await queueView(env.DB, thing.slug, where, day);
    await setItemStatus(env.DB, thing.id, 'public', ACTOR);
    await queueView(env.DB, thing.slug, where, day);
    await setItemStatus(env.DB, thing.id, 'private', ACTOR);
    await queueView(env.DB, thing.slug, where, day);
    expect(await views('2033-05-03')).toEqual([
      { item_id: thing.id, country: 'NZ', region: 'Wellington', count: 1 },
    ]);
  });

  it(`keeps the ${MAX_DISTINCT_PER_DAY}-hosts-a-day cap inside the batch`, async () => {
    const day = new Date('2033-05-04T10:00:00Z');
    const hosts = Array.from({ length: MAX_DISTINCT_PER_DAY + 5 }, (_, i) => `h${i}.example`);
    // In parts: one batch can't hold them all (ANALYTICS_MAX_PENDING).
    for (let i = 0; i < hosts.length; i += 100) {
      await queueCounts(
        env.DB,
        hosts.slice(i, i + 100).map((host) => ({ kind: 'visit' as const, host, where })),
        day,
      );
    }
    const row = await env.DB.prepare(
      "SELECT count(DISTINCT referrer_host) AS n, sum(CASE WHEN referrer_host = ? THEN count ELSE 0 END) AS other FROM analytics_daily WHERE metric = 'visit' AND date = '2033-05-04'",
    )
      .bind(OTHER)
      .first<{ n: number; other: number }>();
    expect(row).toEqual({ n: MAX_DISTINCT_PER_DAY + 1, other: 5 });
  });

  it('a full batch is written at once, without waiting', async () => {
    setAnalyticsFlushDelayForTests(60_000);
    const { db, calls } = countingDb();
    const day = new Date('2033-05-05T10:00:00Z');
    const counts = Array.from({ length: ANALYTICS_MAX_PENDING }, (_, i) => ({
      kind: 'not_found' as const,
      path: `/full-${i}`,
    }));
    await queueCounts(db, counts, day);
    expect(calls.batches).toBe(1);
    expect(calls.statements).toBe(ANALYTICS_MAX_PENDING);
  });

  it('a database that fails loses the batch quietly; the next batch is written', async () => {
    const shown = await item('Batched failure', true);
    const day = new Date('2033-05-06T10:00:00Z');
    const broken = {
      prepare: env.DB.prepare.bind(env.DB),
      batch: () => Promise.reject(new Error('D1 DB is overloaded')),
    } as unknown as D1Database;
    await expect(queueView(broken, shown.slug, where, day)).resolves.toBeUndefined();
    await queueView(env.DB, shown.slug, where, day);
    expect(await views('2033-05-06')).toEqual([
      { item_id: shown.id, country: 'NZ', region: 'Wellington', count: 1 },
    ]);
  });
});
