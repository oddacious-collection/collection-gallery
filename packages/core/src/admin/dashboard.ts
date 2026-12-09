/**
 * The admin dashboard's numbers (ANL-05, M6 step 9, with the owner's
 * extras): the collection (items, cost, estimated value, per category with
 * its subcategories, value over time) and, for a date range, the traffic
 * (visits, views, likes, items, categories, places, referrers, feature use,
 * searches that found nothing, 404s, rate limits).
 *
 * Everything here is read from daily counts and the collection itself; the
 * security log is only counted, never shown or joined to traffic (PRV-03).
 * Admin-only: never imported by public code.
 */
import { z } from 'zod';

export const DASHBOARD_PRESETS = ['7', '30', '90', '365', 'all'] as const;
export type DashboardPreset = (typeof DASHBOARD_PRESETS)[number] | 'custom';

export interface DashboardRange {
  /** Inclusive dates, YYYY-MM-DD (UTC). */
  from: string;
  to: string;
  preset: DashboardPreset;
}

/** Hosts whose visitors came from a search engine (D-93's "share from search"). */
const SEARCH_DOMAINS = new Set([
  'bing.com',
  'duckduckgo.com',
  'search.yahoo.com',
  'yahoo.com',
  'ecosia.org',
  'baidu.com',
  'startpage.com',
  'qwant.com',
  'search.brave.com',
  'kagi.com',
  'naver.com',
  'seznam.cz',
]);
/** Search engines with a domain per country (google.co.uk, yandex.ru …). */
const SEARCH_BRANDS = new Set(['google', 'yandex']);
const LETTERS = /^[a-z]+$/;

/**
 * Referrer rows read for a range (M6 review): visitors choose the Referer,
 * up to 200 new hosts a day, so a long range is capped. The page shows the
 * top 30; the search share counts these rows, which is exact unless the
 * range has more hosts than this (then it slightly undercounts the tail).
 */
const REFERRER_ROWS = 2_000;

/**
 * The host or one of its parent domains is a search engine. Works label by
 * label (no regular expression over the whole visitor-chosen host, which
 * CodeQL flagged as polynomial); hosts are short and capped upstream, and
 * more than 20 labels is never a search engine.
 */
export function isSearchEngine(host: string): boolean {
  const labels = host.toLowerCase().split('.');
  if (labels.length > 20) return false;
  for (let i = 0; i < labels.length; i++) {
    const rest = labels.slice(i);
    if (SEARCH_DOMAINS.has(rest.join('.'))) return true;
    if (
      SEARCH_BRANDS.has(labels[i] ?? '') &&
      rest.length > 1 &&
      rest.slice(1).every((l) => LETTERS.test(l))
    ) {
      return true;
    }
  }
  return false;
}

const IsoDate = z.iso.date();

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function addDays(date: string, n: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return day(d);
}

/**
 * The range from the page's address: `?range=7|30|90|365|all`, or
 * `?from=…&to=…` (a custom range, at most ten years). Anything else: the
 * last 30 days.
 */
export function dashboardRange(params: URLSearchParams, now: Date = new Date()): DashboardRange {
  const today = day(now);
  const from = IsoDate.safeParse(params.get('from'));
  const to = IsoDate.safeParse(params.get('to'));
  if (from.success && to.success && from.data <= to.data && to.data <= today) {
    if (from.data >= addDays(to.data, -3653)) {
      return { from: from.data, to: to.data, preset: 'custom' };
    }
  }
  const asked = params.get('range');
  const preset = (DASHBOARD_PRESETS as readonly string[]).includes(asked ?? '')
    ? (asked as DashboardPreset)
    : '30';
  if (preset === 'all') return { from: '2000-01-01', to: today, preset };
  return { from: addDays(today, -(Number(preset) - 1)), to: today, preset };
}

// ------------------------------------------------------------- collection

export interface CategoryValue {
  id: string;
  name: string;
  depth: number;
  /** Items in it or any subcategory (owned, not in the trash). */
  items: number;
  purchaseCents: number;
  estimateCents: number;
}

export interface CollectionSummary {
  /** Owned items not in the trash, by status. */
  byStatus: { public: number; private: number; draft: number };
  owned: number;
  wishlist: number;
  /** Purchase prices recorded, and how many items have one. */
  purchaseCents: number;
  pricedItems: number;
  /** The latest valuation of each item, and how many items have one. */
  estimateCents: number;
  valuedItems: number;
  categories: CategoryValue[];
  /** Month ends, oldest first: the sum of each item's latest valuation by then. */
  valueOverTime: Array<{ month: string; estimateCents: number }>;
  recent: Array<{ id: string; title: string; status: string; createdAt: string }>;
  /** Items (not in the trash) marked "Needs fixing" (fix-marks.ts). */
  needsFixing: number;
}

const LIVE = `i.deleted_at IS NULL AND i.kind = 'owned'`;
const LATEST_VALUE = `(SELECT v.value_cents FROM valuations v WHERE v.item_id = i.id
  ORDER BY v.date DESC, v.created_at DESC, v.id DESC LIMIT 1)`;

export async function collectionSummary(
  d1: D1Database,
  now: Date = new Date(),
): Promise<CollectionSummary> {
  const [statuses, totals, cats, vals, recent, fixes] = await d1.batch([
    d1.prepare(
      `SELECT i.kind AS kind, i.status AS status, count(*) AS n FROM items i
       WHERE i.deleted_at IS NULL GROUP BY i.kind, i.status`,
    ),
    d1.prepare(
      `SELECT coalesce(sum(i.purchase_price_cents), 0) AS purchase,
              count(i.purchase_price_cents) AS priced,
              coalesce(sum(${LATEST_VALUE}), 0) AS estimate,
              count(${LATEST_VALUE}) AS valued
       FROM items i WHERE ${LIVE}`,
    ),
    // Each category with everything in it or below it, each item once.
    d1.prepare(
      `WITH per_item AS (
         SELECT DISTINCT cc.ancestor_id AS cat, i.id AS item,
                i.purchase_price_cents AS purchase, ${LATEST_VALUE} AS estimate
         FROM category_closure cc
         JOIN item_categories ic ON ic.category_id = cc.descendant_id
         JOIN items i ON i.id = ic.item_id
         WHERE ${LIVE})
       SELECT cat, count(*) AS n, coalesce(sum(purchase), 0) AS purchase,
              coalesce(sum(estimate), 0) AS estimate
       FROM per_item GROUP BY cat`,
    ),
    d1.prepare(
      `SELECT v.item_id AS item, v.date AS date, v.value_cents AS cents
       FROM valuations v JOIN items i ON i.id = v.item_id
       WHERE ${LIVE} ORDER BY v.item_id, v.date, v.created_at, v.id`,
    ),
    d1.prepare(
      `SELECT i.id AS id, i.title AS title, i.status AS status, i.created_at AS createdAt
       FROM items i WHERE ${LIVE} ORDER BY i.created_at DESC LIMIT 10`,
    ),
    // The same count as the item list's "Needs fixing" filter (the wishlist too).
    d1.prepare(
      `SELECT count(*) AS n FROM item_fix_marks f
       JOIN items i ON i.id = f.item_id WHERE i.deleted_at IS NULL`,
    ),
  ]);

  const byStatus = { public: 0, private: 0, draft: 0 };
  let owned = 0;
  let wishlist = 0;
  for (const r of statuses?.results as Array<{ kind: string; status: string; n: number }>) {
    if (r.kind === 'wishlist') {
      wishlist += r.n;
      continue;
    }
    owned += r.n;
    if (r.status in byStatus) byStatus[r.status as keyof typeof byStatus] += r.n;
  }
  const t = (totals?.results[0] ?? {}) as {
    purchase?: number;
    priced?: number;
    estimate?: number;
    valued?: number;
  };

  // The category tree in display order, with the sums.
  const sums = new Map(
    (cats?.results as Array<{ cat: string; n: number; purchase: number; estimate: number }>).map(
      (r) => [r.cat, r],
    ),
  );
  const tree = await d1
    .prepare('SELECT id, parent_id AS parentId, name, position FROM categories')
    .all<{ id: string; parentId: string | null; name: string; position: number }>();
  const children = new Map<string | null, typeof tree.results>();
  for (const c of tree.results) {
    const list = children.get(c.parentId) ?? [];
    list.push(c);
    children.set(c.parentId, list);
  }
  const categories: CategoryValue[] = [];
  const walk = (parent: string | null, depth: number) => {
    const list = (children.get(parent) ?? []).sort(
      (a, b) => a.position - b.position || a.name.localeCompare(b.name),
    );
    for (const c of list) {
      const s = sums.get(c.id);
      categories.push({
        id: c.id,
        name: c.name,
        depth,
        items: s?.n ?? 0,
        purchaseCents: s?.purchase ?? 0,
        estimateCents: s?.estimate ?? 0,
      });
      walk(c.id, depth + 1);
    }
  };
  walk(null, 0);

  return {
    byStatus,
    owned,
    wishlist,
    purchaseCents: t.purchase ?? 0,
    pricedItems: t.priced ?? 0,
    estimateCents: t.estimate ?? 0,
    valuedItems: t.valued ?? 0,
    categories,
    valueOverTime: valueByMonth(
      vals?.results as Array<{ item: string; date: string; cents: number }>,
      now,
    ),
    recent: recent?.results as CollectionSummary['recent'],
    needsFixing: (fixes?.results[0] as { n?: number } | undefined)?.n ?? 0,
  };
}

/**
 * For each month end from the first valuation (at most 36 months back) to
 * this month: the sum, over items, of each one's latest valuation dated on
 * or before it. Valuations come sorted by item, then date.
 */
export function valueByMonth(
  rows: Array<{ item: string; date: string; cents: number }>,
  now: Date,
): Array<{ month: string; estimateCents: number }> {
  if (rows.length === 0) return [];
  const first = rows.reduce((m, r) => (r.date < m ? r.date : m), rows[0]?.date ?? '');
  const months: string[] = [];
  const cursor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  for (let i = 0; i < 36; i++) {
    const month = cursor.toISOString().slice(0, 7);
    months.unshift(month);
    if (month <= first.slice(0, 7)) break;
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  const byItem = new Map<string, Array<{ date: string; cents: number }>>();
  for (const r of rows) {
    const list = byItem.get(r.item) ?? [];
    list.push(r);
    byItem.set(r.item, list);
  }
  return months.map((month) => {
    const end = `${month}-31`; // dates compare as text: any day of the month is ≤ this
    let total = 0;
    for (const list of byItem.values()) {
      let latest: number | null = null;
      for (const v of list) if (v.date <= end) latest = v.cents;
      if (latest !== null) total += latest;
    }
    return { month, estimateCents: total };
  });
}

// ---------------------------------------------------------------- traffic

export interface TrafficSummary {
  totals: { visits: number; views: number; likes: number };
  /** Every day of the range (up to the last 366), oldest first. */
  daily: Array<{ date: string; visits: number; views: number; likes: number }>;
  topItems: Array<{ itemId: string; title: string | null; views: number; likes: number }>;
  categories: Array<{ id: string; name: string; views: number; likes: number }>;
  countries: Array<{ country: string; visits: number; views: number; likes: number }>;
  regions: Array<{ country: string; region: string; visits: number; views: number }>;
  referrers: Array<{ host: string; visits: number; search: boolean }>;
  /** Visits from outside: how many came from a search engine, of those with a referrer. */
  searchShare: { fromSearch: number; referred: number; direct: number };
  features: Array<{ metric: string; detail: string; count: number }>;
  searchMisses: Array<{ term: string; count: number }>;
  notFound: Array<{ path: string; count: number }>;
  /** Security events counted by kind and result (never their details). */
  limits: Array<{ kind: string; result: string; count: number; visitors: number }>;
}

const TRAFFIC = new Set(['view', 'like', 'visit']);

export async function trafficSummary(
  d1: D1Database,
  range: DashboardRange,
): Promise<TrafficSummary> {
  const { from, to } = range;
  const [byDay, items, cats, places, regions, refs, features, misses, missing, limits] =
    await d1.batch([
      d1
        .prepare(
          `SELECT date, metric, sum(count) AS n FROM analytics_daily
           WHERE date BETWEEN ? AND ? AND metric IN ('view', 'like', 'visit')
           GROUP BY date, metric`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT a.item_id AS itemId, i.title AS title,
                  sum(CASE WHEN a.metric = 'view' THEN a.count ELSE 0 END) AS views,
                  sum(CASE WHEN a.metric = 'like' THEN a.count ELSE 0 END) AS likes
           FROM analytics_daily a LEFT JOIN items i ON i.id = a.item_id
           WHERE a.date BETWEEN ? AND ? AND a.metric IN ('view', 'like') AND a.item_id != ''
           GROUP BY a.item_id ORDER BY views DESC, likes DESC LIMIT 20`,
        )
        .bind(from, to),
      d1
        .prepare(
          `WITH per_item AS (
             SELECT a.item_id AS item,
                    sum(CASE WHEN a.metric = 'view' THEN a.count ELSE 0 END) AS views,
                    sum(CASE WHEN a.metric = 'like' THEN a.count ELSE 0 END) AS likes
             FROM analytics_daily a
             WHERE a.date BETWEEN ? AND ? AND a.metric IN ('view', 'like') AND a.item_id != ''
             GROUP BY a.item_id),
           pairs AS (
             SELECT DISTINCT cc.ancestor_id AS cat, p.item AS item, p.views AS views, p.likes AS likes
             FROM per_item p
             JOIN item_categories ic ON ic.item_id = p.item
             JOIN category_closure cc ON cc.descendant_id = ic.category_id)
           SELECT c.id AS id, c.name AS name, sum(pairs.views) AS views, sum(pairs.likes) AS likes
           FROM pairs JOIN categories c ON c.id = pairs.cat
           GROUP BY c.id ORDER BY views DESC, likes DESC LIMIT 30`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT country,
                  sum(CASE WHEN metric = 'visit' THEN count ELSE 0 END) AS visits,
                  sum(CASE WHEN metric = 'view' THEN count ELSE 0 END) AS views,
                  sum(CASE WHEN metric = 'like' THEN count ELSE 0 END) AS likes
           FROM analytics_daily
           WHERE date BETWEEN ? AND ? AND metric IN ('view', 'like', 'visit')
           GROUP BY country ORDER BY visits + views DESC LIMIT 50`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT country, region,
                  sum(CASE WHEN metric = 'visit' THEN count ELSE 0 END) AS visits,
                  sum(CASE WHEN metric = 'view' THEN count ELSE 0 END) AS views
           FROM analytics_daily
           WHERE date BETWEEN ? AND ? AND metric IN ('view', 'visit') AND region != ''
           GROUP BY country, region ORDER BY visits + views DESC LIMIT 30`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT referrer_host AS host, sum(count) AS visits FROM analytics_daily
           WHERE date BETWEEN ? AND ? AND metric = 'visit'
           GROUP BY referrer_host ORDER BY visits DESC LIMIT ${REFERRER_ROWS}`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT metric, detail, sum(count) AS count FROM analytics_daily
           WHERE date BETWEEN ? AND ? AND metric NOT IN ('view', 'like', 'visit')
           GROUP BY metric, detail ORDER BY metric, count DESC`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT term, sum(count) AS count FROM search_misses
           WHERE date BETWEEN ? AND ? GROUP BY term ORDER BY count DESC, term LIMIT 30`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT path, sum(count) AS count FROM not_found_paths
           WHERE date BETWEEN ? AND ? GROUP BY path ORDER BY count DESC, path LIMIT 30`,
        )
        .bind(from, to),
      d1
        .prepare(
          `SELECT kind, result, count(*) AS count, count(DISTINCT visitor) AS visitors
           FROM security_events WHERE at >= ? AND at < ?
           GROUP BY kind, result ORDER BY kind, result`,
        )
        .bind(`${from}T00:00:00.000Z`, `${addDays(to, 1)}T00:00:00.000Z`),
    ]);

  const days = new Map<string, { visits: number; views: number; likes: number }>();
  const totals = { visits: 0, views: 0, likes: 0 };
  for (const r of byDay?.results as Array<{ date: string; metric: string; n: number }>) {
    const d = days.get(r.date) ?? { visits: 0, views: 0, likes: 0 };
    const key = r.metric === 'view' ? 'views' : r.metric === 'like' ? 'likes' : 'visits';
    d[key] += r.n;
    totals[key] += r.n;
    days.set(r.date, d);
  }
  // Every day of the range (the last 366 at most), so gaps show as zero.
  const start = from < addDays(to, -365) ? addDays(to, -365) : from;
  const first = [...days.keys()].sort()[0];
  const begin = range.preset === 'all' && first ? (first > start ? first : start) : start;
  const daily: TrafficSummary['daily'] = [];
  for (let d = begin; d <= to; d = addDays(d, 1)) {
    daily.push({ date: d, ...(days.get(d) ?? { visits: 0, views: 0, likes: 0 }) });
  }

  const referrers = (refs?.results as Array<{ host: string; visits: number }>).map((r) => ({
    ...r,
    search: isSearchEngine(r.host),
  }));
  const direct = referrers.find((r) => r.host === '')?.visits ?? 0;
  const referred = referrers.filter((r) => r.host !== '').reduce((s, r) => s + r.visits, 0);
  const fromSearch = referrers.filter((r) => r.search).reduce((s, r) => s + r.visits, 0);

  return {
    totals,
    daily,
    topItems: items?.results as TrafficSummary['topItems'],
    categories: cats?.results as TrafficSummary['categories'],
    countries: places?.results as TrafficSummary['countries'],
    regions: regions?.results as TrafficSummary['regions'],
    referrers,
    searchShare: { fromSearch, referred, direct },
    features: (features?.results as TrafficSummary['features']).filter(
      (f) => !TRAFFIC.has(f.metric),
    ),
    searchMisses: misses?.results as TrafficSummary['searchMisses'],
    notFound: missing?.results as TrafficSummary['notFound'],
    limits: limits?.results as TrafficSummary['limits'],
  };
}
