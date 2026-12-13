/**
 * Smoke check (Train 8 lane A1): the real database still has the public
 * change counter and every one of its triggers (migration 0026). A restore,
 * or a migration that rebuilt a table (SQLite drops a table's triggers with
 * it), would otherwise silently stop the counter, and cached public copies
 * would outlive a hide until their 1-hour ceiling (INV-1).
 *
 * Read-only: two SELECTs on `sqlite_master` and `public_version`, no bound
 * values. Prints check names and counts only, never values.
 *
 * Needs wrangler's credentials (CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID).
 * Without them: a failure in CI (fail closed), a skipped note locally.
 */
import { publicVersionTriggerNames } from '../../packages/core/src/public/public-version.ts';
import { d1Query } from './d1.ts';

export function checkPublicVersionTriggers(
  env: 'staging' | 'production',
  check: (ok: boolean, message: string) => void,
): void {
  if (!process.env['CLOUDFLARE_API_TOKEN']) {
    if (process.env['CI']) {
      check(false, `${env} change-counter triggers: CLOUDFLARE_API_TOKEN missing, can't check`);
    } else {
      console.log(`skip ${env} change-counter triggers (no CLOUDFLARE_API_TOKEN here)`);
    }
    return;
  }
  const target = { kind: 'remote', env } as const;
  try {
    const rows = d1Query<{ name: string }>(
      target,
      "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'public_version_%'",
    );
    const have = new Set(rows.map((r) => r.name));
    const missing = publicVersionTriggerNames().filter((n) => !have.has(n));
    check(
      missing.length === 0,
      `${env} has all ${publicVersionTriggerNames().length} change-counter triggers` +
        (missing.length ? ` (missing: ${missing.join(', ')})` : ''),
    );
    const [row] = d1Query<{ n: number }>(
      target,
      'SELECT count(*) AS n FROM public_version WHERE id = 1 AND version > 0',
    );
    check((row?.n ?? 0) === 1, `${env} change counter row present`);
  } catch (err) {
    // Wrangler's own error text can name the database; keep the first line only.
    const first = err instanceof Error ? (err.message.split('\n')[0] ?? '') : 'error';
    check(false, `${env} change-counter triggers: query failed (${first.slice(0, 200)})`);
  }
}
