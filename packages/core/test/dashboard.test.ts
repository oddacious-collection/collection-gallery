/**
 * The dashboard's numbers (ANL-05, M6 step 9): the range from the address,
 * the collection per category including subcategories (each item once),
 * value over time from valuations, and traffic for the range only.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createCategory } from '../src/admin/categories.ts';
import {
  collectionSummary,
  dashboardRange,
  isSearchEngine,
  trafficSummary,
  valueByMonth,
} from '../src/admin/dashboard.ts';
import { createItem, setItemCategories } from '../src/admin/items.ts';
import { addValuation } from '../src/admin/records.ts';
import { ulid } from '../src/ids.ts';
import { ACTOR } from './db-helpers.ts';

const NOW = new Date('2026-12-03T12:00:00Z');

async function counted(
  date: string,
  metric: string,
  n: number,
  extra: Record<string, string> = {},
) {
  await env.DB.prepare(
    `INSERT INTO analytics_daily (date, item_id, metric, detail, country, region, referrer_host, count)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      date,
      extra['item'] ?? '',
      metric,
      extra['detail'] ?? '',
      extra['country'] ?? '',
      extra['region'] ?? '',
      extra['host'] ?? '',
      n,
    )
    .run();
}

describe('dashboard (ANL-05)', () => {
  it('reads the range from the address, defaulting to 30 days', () => {
    const p = (q: string) => dashboardRange(new URLSearchParams(q), NOW);
    expect(p('')).toEqual({ from: '2026-11-04', to: '2026-12-03', preset: '30' });
    expect(p('range=7')).toEqual({ from: '2026-11-27', to: '2026-12-03', preset: '7' });
    expect(p('range=all').from).toBe('2000-01-01');
    expect(p('from=2026-01-01&to=2026-01-31')).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
      preset: 'custom',
    });
    // Backwards, in the future, or nonsense: the default.
    expect(p('from=2026-02-01&to=2026-01-01').preset).toBe('30');
    expect(p('from=2026-01-01&to=2027-01-01').preset).toBe('30');
    expect(p('range=x').preset).toBe('30');
  });

  it('sums each category with its subcategories, each item once, with cost and value', async () => {
    const rocks = (await createCategory(env.DB, { name: 'Dash rocks' }, ACTOR)).id;
    const irons = (await createCategory(env.DB, { name: 'Dash irons', parentId: rocks }, ACTOR)).id;
    const a = await createItem(env.DB, { title: 'Dash A' }, ACTOR);
    const b = await createItem(env.DB, { title: 'Dash B' }, ACTOR);
    // A is in both the parent and the child: counted once in the parent.
    await setItemCategories(env.DB, a.id, [rocks, irons], ACTOR);
    await setItemCategories(env.DB, b.id, [irons], ACTOR);
    await env.DB.prepare('UPDATE items SET purchase_price_cents = 1000 WHERE id IN (?, ?)')
      .bind(a.id, b.id)
      .run();
    await addValuation(env.DB, a.id, { date: '2026-01-15', valueCents: 5000 }, ACTOR);
    await addValuation(env.DB, a.id, { date: '2026-03-01', valueCents: 7000 }, ACTOR);
    await addValuation(env.DB, b.id, { date: '2026-02-10', valueCents: 2000 }, ACTOR);

    const s = await collectionSummary(env.DB, NOW);
    const parent = s.categories.find((c) => c.id === rocks);
    const child = s.categories.find((c) => c.id === irons);
    expect(parent).toMatchObject({ items: 2, purchaseCents: 2000, estimateCents: 9000, depth: 0 });
    expect(child).toMatchObject({ items: 2, depth: 1 });
    expect(s.estimateCents).toBeGreaterThanOrEqual(9000);
    expect(s.recent.map((r) => r.id)).toContain(b.id);
  });

  it('values the collection at each month end from the latest valuation by then', () => {
    const rows = [
      { item: 'a', date: '2026-01-15', cents: 5000 },
      { item: 'a', date: '2026-03-01', cents: 7000 },
      { item: 'b', date: '2026-02-10', cents: 2000 },
    ];
    expect(valueByMonth(rows, new Date('2026-04-02T00:00:00Z'))).toEqual([
      { month: '2026-01', estimateCents: 5000 },
      { month: '2026-02', estimateCents: 7000 },
      { month: '2026-03', estimateCents: 9000 },
      { month: '2026-04', estimateCents: 9000 },
    ]);
    expect(valueByMonth([], NOW)).toEqual([]);
  });

  it('counts traffic for the range only, with places, referrers and search share', async () => {
    const item = await createItem(env.DB, { title: 'Dash viewed' }, ACTOR);
    await counted('2026-12-01', 'view', 5, { item: item.id, country: 'US', region: 'Kansas' });
    await counted('2026-12-02', 'like', 2, { item: item.id, country: 'US' });
    await counted('2026-12-02', 'visit', 3, { host: 'www.google.com', country: 'US' });
    await counted('2026-12-02', 'visit', 1, { host: 'example.net', country: 'NZ' });
    await counted('2026-12-02', 'visit', 4, { country: 'NZ' });
    await counted('2026-12-02', 'search', 6, { detail: '' });
    await counted('2025-01-01', 'view', 99, { item: item.id, country: 'US' }); // out of range
    await env.DB.prepare('INSERT INTO search_misses (date, term, count) VALUES (?, ?, ?)')
      .bind('2026-12-02', 'pallasite moon', 2)
      .run();
    await env.DB.prepare(
      `INSERT INTO security_events (id, at, kind, result, visitor, ip) VALUES (?, ?, 'search', 'refused', 'v1', '192.0.2.1')`,
    )
      .bind(ulid(), '2026-12-02T10:00:00.000Z')
      .run();

    const t = await trafficSummary(env.DB, dashboardRange(new URLSearchParams('range=7'), NOW));
    expect(t.totals).toEqual({ visits: 8, views: 5, likes: 2 });
    expect(t.daily).toHaveLength(7);
    expect(t.daily.find((d) => d.date === '2026-12-02')).toMatchObject({ visits: 8, likes: 2 });
    expect(t.topItems[0]).toMatchObject({
      itemId: item.id,
      title: 'Dash viewed',
      views: 5,
      likes: 2,
    });
    expect(t.countries.find((c) => c.country === 'US')).toMatchObject({
      visits: 3,
      views: 5,
      likes: 2,
    });
    expect(t.regions[0]).toMatchObject({ country: 'US', region: 'Kansas', views: 5 });
    expect(t.searchShare).toEqual({ fromSearch: 3, referred: 4, direct: 4 });
    expect(t.features).toEqual([{ metric: 'search', detail: '', count: 6 }]);
    expect(t.searchMisses).toEqual([{ term: 'pallasite moon', count: 2 }]);
    expect(t.limits).toEqual([{ kind: 'search', result: 'refused', count: 1, visitors: 1 }]);
    // Only counts from the security log, never its details.
    expect(JSON.stringify(t)).not.toContain('192.0.2.1');
  });

  it('knows the common search engines', () => {
    for (const h of ['www.google.com', 'google.co.uk', 'duckduckgo.com', 'www.bing.com']) {
      expect(isSearchEngine(h)).toBe(true);
    }
    for (const h of ['notgoogle.example', 'example.com', '']) expect(isSearchEngine(h)).toBe(false);
    // Parent domains count; brand domains need letters-only labels after them.
    for (const h of [
      'SEARCH.Brave.com',
      'images.google.com.br',
      'yandex.ru',
      'm.search.yahoo.com',
    ]) {
      expect(isSearchEngine(h)).toBe(true);
    }
    for (const h of ['google', 'google.c0m', 'bing.com.evil.example', 'kagi.com.']) {
      expect(isSearchEngine(h)).toBe(false);
    }
    // Long hostile hosts answer at once.
    expect(isSearchEngine('a.'.repeat(50_000) + 'com')).toBe(false);
  });
});
