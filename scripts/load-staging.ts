/**
 * Staging load test (Train 8, owner-approved 2026-12-13). Sends a realistic
 * mix of public requests to STAGING through the Access service token, at a
 * rising rate, and reports per stage and per kind of request: how many,
 * which statuses, and how long they took. Run by
 * .github/workflows/load-staging.yml (by hand only), before and after a
 * change, to compare.
 *
 * Staging has no edge cache (workers.dev, D-45/D-117), so every page and
 * photo goes to the Worker and the database: this measures the worst case,
 * the uncached database path. It never touches production.
 *
 * Known distortion: all requests come from one runner, i.e. one visitor.
 * Per-visitor limits that answer without the database (like checks over
 * LIKE_CHECK_LIMITER, beacons over BEACON_LIMITER, the security log's
 * allowance) therefore make likes, beacons and logging cheaper here than
 * for many real visitors. The report says so. Searches are left out (their
 * own escalating limiter, D-105, would block one visitor at once).
 *
 * Prints counts, statuses and timings only: never an address, slug or key.
 *
 * Env: STAGING_PUBLIC_URL, CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET.
 * Optional: LOAD_STAGES ("rate:seconds,..."; default a ramp to 150/s over
 * ~5 min), LOAD_STOP_ERROR_RATE (default 0.05: stop when more than 5% of the
 * last 10 s were server errors or failures), LOAD_MAX_IN_FLIGHT (400),
 * LOAD_LABEL (a name for the report, e.g. "before").
 */
import { appendFileSync } from 'node:fs';

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

const origin = env('STAGING_PUBLIC_URL').replace(/\/$/, '');
const auth = {
  'CF-Access-Client-Id': env('CF_ACCESS_CLIENT_ID'),
  'CF-Access-Client-Secret': env('CF_ACCESS_CLIENT_SECRET'),
};
const label = process.env['LOAD_LABEL'] ?? 'run';
const stopRate = Number(process.env['LOAD_STOP_ERROR_RATE'] ?? '0.05');
const maxInFlight = Number(process.env['LOAD_MAX_IN_FLIGHT'] ?? '400');
const TIMEOUT_MS = 15_000;
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36 cg-load-test';

export interface Stage {
  rate: number;
  seconds: number;
}

export function parseStages(text: string): Stage[] {
  const stages = text.split(',').map((part) => {
    const [rate, seconds] = part.split(':').map((n) => Number(n.trim()));
    if (!rate || !seconds || rate <= 0 || seconds <= 0 || rate > 500 || seconds > 600) {
      throw new Error(`bad stage "${part}" (rate 1-500 per second, 1-600 seconds)`);
    }
    return { rate, seconds };
  });
  const total = stages.reduce((n, s) => n + s.rate * s.seconds, 0);
  if (total > 60_000) throw new Error(`too many requests (${total}); the cap is 60,000`);
  return stages;
}

// ~5 min, ~33 k requests if nothing stops it early.
const stages = parseStages(process.env['LOAD_STAGES'] || '5:30,25:45,50:60,100:60,150:90');

type Kind =
  | 'page'
  | 'page-head'
  | 'feed'
  | 'photo'
  | 'like-check'
  | 'view-beacon'
  | 'visit-beacon'
  | 'not-found';

/** Per visitor-minute in load-assessment.md's model: 3 pages, ~8 fragments, ~20 photos, ~15 like checks, ~15 view beacons, 1 visit beacon; plus some 404s and HEADs. */
const MIX: [Kind, number][] = [
  ['page', 3],
  ['page-head', 0.3],
  ['feed', 8],
  ['photo', 20],
  ['like-check', 15],
  ['view-beacon', 15],
  ['visit-beacon', 1],
  ['not-found', 1],
];

interface Targets {
  pages: string[];
  feeds: string[];
  photos: string[];
  slugs: string[];
}

function decode(s: string): string {
  // One pass, so an entity is never unescaped twice (CodeQL js/double-escaping).
  return s.replace(/&(amp|#38|quot);/g, (_, e: string) => (e === 'quot' ? '"' : '&'));
}

async function getText(path: string): Promise<string> {
  const res = await fetch(origin + path, { headers: { ...auth, 'user-agent': UA } });
  if (!res.ok) throw new Error(`discovery: a page answered ${res.status}`);
  return res.text();
}

/** Finds the site's own addresses the way a visitor's browser would meet them. */
async function discover(): Promise<Targets> {
  const pages = new Set<string>(['/', '/collections', '/about']);
  const sitemap = await getText('/sitemap.xml');
  for (const m of sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const u = new URL(decode(m[1] ?? ''));
    pages.add(u.pathname + u.search);
  }
  const feeds = new Set<string>();
  const photos = new Set<string>();
  const slugs = new Set<string>();
  const sample = [
    '/',
    ...[...pages].filter((p) => p.startsWith('/category/')).slice(0, 6),
    ...[...pages].filter((p) => p.startsWith('/item/')).slice(0, 10),
  ];
  for (const path of sample) {
    const html = await getText(path);
    for (const m of html.matchAll(/data-context="([^"]*)"/g)) {
      const ctx = decode(m[1] ?? '').replace(/^\?/, '');
      for (let offset = 1; offset <= 9; offset += 2) {
        const p = new URLSearchParams(ctx);
        p.set('offset', String(offset));
        p.set('limit', '2');
        feeds.add(`/feed?${p.toString()}`);
      }
    }
    // Item links as feeds and lists make them (with their list context).
    for (const m of html.matchAll(/href="(\/item\/[^"#]+)"/g)) pages.add(decode(m[1] ?? ''));
    for (const m of html.matchAll(/data-slug="([^"]+)"/g)) slugs.add(decode(m[1] ?? ''));
    for (const m of html.matchAll(/(?:src|srcset|poster)="([^"]+)"/g)) {
      for (const part of decode(m[1] ?? '').split(',')) {
        const url = part.trim().split(/\s+/)[0] ?? '';
        const i = url.indexOf('/media/');
        if (i >= 0) photos.add(url.slice(i));
      }
    }
  }
  for (const p of pages) {
    const m = /^\/item\/([^/?#]+)/.exec(p);
    if (m?.[1]) slugs.add(decodeURIComponent(m[1]));
  }
  return { pages: [...pages], feeds: [...feeds], photos: [...photos], slugs: [...slugs] };
}

interface Bucket {
  count: number;
  statuses: Map<string, number>;
  ms: number[];
}

const results = new Map<string, Bucket>(); // `${stage}|${kind}`
const recent: { t: number; bad: boolean }[] = [];

function note(stage: number, kind: Kind, status: string, ms: number): void {
  const key = `${stage}|${kind}`;
  let b = results.get(key);
  if (!b) results.set(key, (b = { count: 0, statuses: new Map(), ms: [] }));
  b.count++;
  b.statuses.set(status, (b.statuses.get(status) ?? 0) + 1);
  b.ms.push(ms);
  const bad = status === 'error' || status === 'timeout' || status.startsWith('5');
  recent.push({ t: Date.now(), bad });
}

function pick<T>(list: T[]): T {
  return list[Math.floor(Math.random() * list.length)] as T;
}

function pickKind(): Kind {
  const total = MIX.reduce((n, [, w]) => n + w, 0);
  let r = Math.random() * total;
  for (const [kind, w] of MIX) {
    if ((r -= w) <= 0) return kind;
  }
  return 'page';
}

let missing = 0;
function requestFor(kind: Kind, t: Targets): { url: string; init: RequestInit } {
  const headers: Record<string, string> = { ...auth, 'user-agent': UA };
  switch (kind) {
    case 'page':
      return {
        url: origin + pick(t.pages),
        init: {
          headers: { ...headers, 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' },
        },
      };
    case 'page-head':
      return { url: origin + pick(t.pages), init: { method: 'HEAD', headers } };
    case 'feed':
      return {
        url: origin + pick(t.feeds),
        init: { headers: { ...headers, accept: 'text/html', 'sec-fetch-site': 'same-origin' } },
      };
    case 'photo':
      return {
        url: origin + pick(t.photos),
        init: { headers: { ...headers, referer: `${origin}/`, 'sec-fetch-dest': 'image' } },
      };
    case 'like-check':
      return {
        url: `${origin}/like?s=${encodeURIComponent(pick(t.slugs))}`,
        init: { headers: { ...headers, 'sec-fetch-site': 'same-origin' } },
      };
    case 'view-beacon':
      return {
        url: `${origin}/beacon`,
        init: {
          method: 'POST',
          body: `k=view&s=${encodeURIComponent(pick(t.slugs))}`,
          headers: {
            ...headers,
            'content-type': 'text/plain;charset=UTF-8',
            'sec-fetch-site': 'same-origin',
          },
        },
      };
    case 'visit-beacon':
      return {
        url: `${origin}/beacon`,
        init: {
          method: 'POST',
          body: 'k=visit&r=www.reddit.com',
          headers: {
            ...headers,
            'content-type': 'text/plain;charset=UTF-8',
            'sec-fetch-site': 'same-origin',
          },
        },
      };
    case 'not-found':
      missing++;
      return missing % 2
        ? {
            url: `${origin}/item/load-test-missing-${missing}`,
            init: { headers: { ...headers, 'sec-fetch-mode': 'navigate' } },
          }
        : {
            url: `${origin}/media/load-test-missing-${missing}.webp`,
            init: { headers: { ...headers, referer: `${origin}/` } },
          };
  }
}

let inFlight = 0;
let skipped = 0;

async function fire(stage: number, t: Targets): Promise<void> {
  let kind = pickKind();
  if (kind === 'feed' && t.feeds.length === 0) kind = 'page';
  if (kind === 'photo' && t.photos.length === 0) kind = 'page';
  const { url, init } = requestFor(kind, t);
  const start = performance.now();
  inFlight++;
  try {
    const res = await fetch(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await res.arrayBuffer();
    note(stage, kind, String(res.status), performance.now() - start);
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    note(stage, kind, name === 'TimeoutError' ? 'timeout' : 'error', performance.now() - start);
  } finally {
    inFlight--;
  }
}

function errorRateLast10s(): { rate: number; n: number } {
  const since = Date.now() - 10_000;
  while (recent.length && (recent[0]?.t ?? 0) < since) recent.shift();
  const n = recent.length;
  return { rate: n ? recent.filter((r) => r.bad).length / n : 0, n };
}

function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return Math.round(
    sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))] ?? 0,
  );
}

async function main(): Promise<void> {
  const t = await discover();
  console.log(
    `discovered: ${t.pages.length} pages, ${t.feeds.length} feed fragments, ${t.photos.length} photos, ${t.slugs.length} items`,
  );
  if (!t.pages.length || !t.slugs.length) throw new Error('discovery found nothing to request');
  const startedAt = new Date();
  let stoppedEarly = '';
  const pending = new Set<Promise<void>>();
  outer: for (const [i, stage] of stages.entries()) {
    const stageStart = performance.now();
    let sent = 0;
    while (performance.now() - stageStart < stage.seconds * 1000) {
      const due = Math.floor(((performance.now() - stageStart) / 1000) * stage.rate);
      while (sent < due) {
        sent++;
        if (inFlight >= maxInFlight) {
          skipped++;
          continue;
        }
        const p = fire(i, t);
        pending.add(p);
        void p.finally(() => pending.delete(p));
      }
      const { rate, n } = errorRateLast10s();
      if (n >= 200 && rate > stopRate) {
        stoppedEarly = `stopped in stage ${i + 1} (${stage.rate}/s): ${(rate * 100).toFixed(1)}% server errors or failures in the last 10 s`;
        break outer;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  await Promise.allSettled([...pending]);
  const endedAt = new Date();

  const lines: string[] = [];
  lines.push(`## Staging load test: ${label}`);
  lines.push('');
  lines.push(
    `From ${startedAt.toISOString()} to ${endedAt.toISOString()} (UTC). ${stoppedEarly || 'Ran every stage.'}`,
  );
  if (skipped) lines.push(`Not sent (over ${maxInFlight} in flight): ${skipped}.`);
  lines.push('');
  lines.push('| Stage | Kind | Requests | Statuses | p50 ms | p95 ms | p99 ms |');
  lines.push('|---|---|---:|---|---:|---:|---:|');
  for (const [i, stage] of stages.entries()) {
    let stageTotal = 0;
    let stageBad = 0;
    const all: number[] = [];
    for (const [kind] of MIX) {
      const b = results.get(`${i}|${kind}`);
      if (!b) continue;
      const sorted = [...b.ms].sort((a, z) => a - z);
      all.push(...b.ms);
      stageTotal += b.count;
      for (const [s, n] of b.statuses)
        if (s.startsWith('5') || s === 'error' || s === 'timeout') stageBad += n;
      const statuses = [...b.statuses]
        .sort()
        .map(([s, n]) => `${s}×${n}`)
        .join(' ');
      lines.push(
        `| ${i + 1} (${stage.rate}/s) | ${kind} | ${b.count} | ${statuses} | ${pct(sorted, 50)} | ${pct(sorted, 95)} | ${pct(sorted, 99)} |`,
      );
    }
    if (stageTotal) {
      all.sort((a, z) => a - z);
      lines.push(
        `| ${i + 1} (${stage.rate}/s) | **all** | **${stageTotal}** | **${((stageBad / stageTotal) * 100).toFixed(2)}% 5xx/failed** | ${pct(all, 50)} | ${pct(all, 95)} | ${pct(all, 99)} |`,
      );
    }
  }
  lines.push('');
  lines.push(
    'One runner = one visitor: like checks, beacons and the security log are cheaper here than for many real visitors (their per-visitor limits answer without the database). Searches are not included. Staging has no edge cache: every request takes the uncached path.',
  );
  const report = lines.join('\n');
  console.log(report);
  const summary = process.env['GITHUB_STEP_SUMMARY'];
  if (summary) appendFileSync(summary, `${report}\n`);
}

await main();
