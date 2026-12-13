/**
 * Shared steps for the leak suite runners (scripts/leak-local.ts and
 * scripts/leak-staging.ts): apply SQL, read private facts from the
 * database, run one crawl phase.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import {
  crawl,
  healthLine,
  kindsLine,
  pacingReport,
  type CrawlResult,
  type Forbidden,
  type RateLimits,
} from './crawl.ts';
import { phaseChecks, type Phase } from './config.ts';
import type { Must404 } from './sample.ts';

export const ROOT = path.join(import.meta.dirname, '../..');
const ADMIN_CONFIG = path.join(ROOT, 'apps/admin/wrangler.jsonc');

export type Target = { kind: 'local' } | { kind: 'staging' };

function wranglerArgs(target: Target): string[] {
  return target.kind === 'local'
    ? ['--local', '--config', ADMIN_CONFIG, '--persist-to', path.join(ROOT, '.wrangler/state')]
    : ['--remote', '--config', ADMIN_CONFIG, '--env', 'staging'];
}

/**
 * Runs Wrangler's own entry script with this Node: no shell on any platform,
 * so arguments (SQL included) arrive exactly as given, on Windows and Linux.
 */
function wrangler(args: string[]): string {
  const entry = path.join(ROOT, 'node_modules/wrangler/bin/wrangler.js');
  return execFileSync(process.execPath, [entry, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 64 * 1024 * 1024,
  });
}

export function applySql(target: Target, file: string): void {
  wrangler([
    'd1',
    'execute',
    'DB',
    ...wranglerArgs(target),
    '--file',
    path.join(ROOT, 'tests/leak', file),
    '--yes',
  ]);
}

/**
 * Every private storage key and every internal ID, as forbidden strings,
 * plus the private keys as URLs that must 404. Labels never contain values.
 * The must-404s carry their sample pool (D-192): staging samples them,
 * the local suite (a few dozen) checks them all.
 */
export function privateFacts(target: Target): {
  forbidden: Forbidden[];
  must404: Must404[];
} {
  // One query per call: D1 limits compound SELECTs, and remote `--file`
  // runs use Cloudflare's import API, which returns no rows.
  const queries = [
    "SELECT 'master' AS kind, original_key AS v FROM media",
    "SELECT 'captions' AS kind, captions_key AS v FROM media WHERE captions_key IS NOT NULL",
    "SELECT 'hidden photo' AS kind, v.key AS v, CASE WHEN m.deleted_at IS NOT NULL THEN 'removed photo, ' ELSE '' END || i.status || '/' || i.kind || CASE WHEN i.deleted_at IS NULL THEN '' ELSE '/trashed' END AS g FROM media_variants v JOIN media m ON m.id = v.media_id JOIN items i ON i.id = m.item_id WHERE m.deleted_at IS NOT NULL OR NOT (i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)",
    "SELECT 'inbox photo' AS kind, json_extract(p.value, '$.key') AS v FROM inbox_photos, json_each(inbox_photos.parts) AS p",
    "SELECT 'document' AS kind, key AS v FROM documents",
    // Import bookkeeping (M2, D-70): admin-only values, never storage keys.
    "SELECT 'import key' AS kind, import_key AS v FROM items WHERE import_key IS NOT NULL",
    "SELECT 'source hash' AS kind, source_hash AS v FROM media WHERE source_hash IS NOT NULL",
    "SELECT 'id' AS kind, id AS v FROM items",
    "SELECT 'id' AS kind, id AS v FROM media",
    "SELECT 'id' AS kind, id AS v FROM categories",
    "SELECT 'id' AS kind, id AS v FROM tags",
    "SELECT 'id' AS kind, id AS v FROM inbox_photos",
  ];
  const rows = queries.flatMap((q) => {
    const out = wrangler([
      'd1',
      'execute',
      'DB',
      ...wranglerArgs(target),
      '--json',
      '--command',
      q,
    ]);
    const json = JSON.parse(out.slice(out.indexOf('['))) as Array<{
      results?: Array<{ kind: string; v: string; g?: string }>;
    }>;
    return json.flatMap((r) => r.results ?? []);
  });
  // The sentinel rows alone guarantee some; none means the query path broke,
  // which must never look like "nothing private exists".
  if (!rows.some((r) => r.kind === 'id') || !rows.some((r) => r.kind === 'master')) {
    throw new Error(`read ${rows.length} private facts from D1; expected IDs and photo keys`);
  }
  const counts = new Map<string, number>();
  const forbidden: Forbidden[] = [];
  const must404: Must404[] = [];
  /** In the private bucket, which the public Worker can't reach (D-192). */
  const privateBucket = new Set(['master', 'captions', 'document']);
  for (const row of rows) {
    if (!row.v) continue;
    const n = (counts.get(row.kind) ?? 0) + 1;
    counts.set(row.kind, n);
    const label =
      row.kind === 'id'
        ? `internal ID #${n}`
        : row.kind.endsWith('key') || row.kind.endsWith('hash')
          ? `${row.kind} #${n}`
          : `${row.kind} key #${n}`;
    // IDs are upper-case ULIDs; matching them case-sensitively avoids chance hits in lower-case keys.
    forbidden.push({ label, value: row.v, caseSensitive: row.kind === 'id' });
    // Storage keys must also 404 as media URLs; IDs and import values aren't keys.
    if (!['id', 'import key', 'source hash'].includes(row.kind)) {
      must404.push({
        label,
        path: `/media/${row.v}`,
        pool: privateBucket.has(row.kind) ? 'private-bucket file' : 'public-bucket file',
        group: privateBucket.has(row.kind) ? row.kind : `${row.kind}: ${row.g ?? ''}`,
      });
    }
  }
  return { forbidden, must404 };
}

export async function runPhase(
  phase: Phase,
  base: string,
  facts: ReturnType<typeof privateFacts>,
  headers: Record<string, string> = {},
  /**
   * Must-404 paths already checked in an earlier phase. Only the two toggle
   * items change between phases, so phase B re-checks every page but only the
   * private files that are new since phase A (2026-12-01: halves the run).
   */
  alreadyChecked: ReadonlySet<string> = new Set(),
  /** The media host, when files have their own (M7 step 4; local runs). */
  mediaBase?: string,
  /**
   * Picks which of the real data's must-404s to check (D-192: staging
   * samples; the planted ones in config.ts are always all checked).
   */
  sample: (must404: Must404[]) => Must404[] = (m) => m,
  /** Request rates (Train 8: staging); left out locally, which runs as fast as it can. */
  rates?: RateLimits,
): Promise<CrawlResult> {
  const checks = phaseChecks(phase);
  const unchecked = facts.must404.filter((m) => !alreadyChecked.has(m.path));
  const newMust404 = sample(unchecked);

  const started = Date.now();
  const result = await crawl({
    base,
    ...(mediaBase ? { mediaBase } : {}),
    headers,
    forbidden: [...checks.forbidden, ...facts.forbidden],
    must404: [...checks.must404, ...newMust404],
    must200: checks.must200,
    searches: checks.searches,
    ...(rates ? { rates } : {}),
    log: (l) => console.log(`  ${l}`),
  });
  console.log(`  Pages by kind: ${kindsLine(result.kinds)}`);
  console.log(
    `Phase ${phase.toUpperCase()}: ${result.requests} requests (${result.pages} pages, ${result.files} files), ` +
      `${checks.forbidden.length + facts.forbidden.length} forbidden strings, ` +
      `${checks.must404.length + newMust404.length} must-404 URLs` +
      (alreadyChecked.size
        ? ` (${facts.must404.length - unchecked.length} unchanged since the last phase)`
        : '') +
      (newMust404.length < unchecked.length
        ? ` (a sample of ${newMust404.length} of the data's ${unchecked.length})`
        : '') +
      ': ' +
      (result.failures.length === 0
        ? 'no leaks.'
        : `${result.failures.length} FAILURES (${result.unchecked} could not be checked: the site kept erroring).`),
  );
  console.log(`  Site health: ${healthLine(result)}.`);
  console.log(
    `  So far: ${pacingReport()}; this phase took ${((Date.now() - started) / 60_000).toFixed(1)} min.`,
  );
  return result;
}

/**
 * Proves the crawler can find a leak: a short crawl in which a known PUBLIC
 * title is declared forbidden and a public page is declared must-404. Both
 * must be reported, or the suite itself is broken.
 */
export async function selfCheck(
  base: string,
  headers: Record<string, string> = {},
  mediaBase?: string,
  rates?: RateLimits,
): Promise<boolean> {
  const result = await crawl({
    base,
    ...(mediaBase ? { mediaBase } : {}),
    ...(rates ? { rates } : {}),
    headers,
    forbidden: [{ label: 'self-check marker', value: 'Leak test public item' }],
    must404: [{ label: 'self-check page', path: '/item/leak-test-public-item' }],
    must200: [],
    searches: ['leak'],
    shuffles: false,
    maxRequests: 60,
  });
  const ok =
    result.failures.some((f) => f.includes('contains self-check marker')) &&
    result.failures.some((f) => f.startsWith('self-check page: answered 200'));
  console.log(
    `Self-check: ${ok ? 'the crawler detects planted leaks.' : 'FAILED: a planted leak went unnoticed.'}`,
  );
  // What it did see, to tell a broken crawler from a site that wasn't
  // answering (2026-12-03: one failure right after a deploy, not repeatable).
  if (!ok) {
    console.log(`  ${result.requests} requests, ${result.pages} pages; findings:`);
    for (const f of result.failures.slice(0, 10)) console.log(`  - ${f}`);
  }
  return ok;
}
