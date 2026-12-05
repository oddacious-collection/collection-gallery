/**
 * OPS-03 gate, run by `npm run db:migrate:production` before any migration
 * reaches production's content database (D-126 (4)).
 *
 * - The database is new (no migrations applied yet): nothing to protect; go.
 * - Nothing is pending: go (the migration step will do nothing).
 * - Migrations are pending on a database with data: a fresh backup must
 *   exist first, so
 *   1. `backup:verify` must pass for production (the newest nightly export at
 *      most 36 hours old, readable and complete; every private original in
 *      the media backup), and
 *   2. a D1 Time Travel bookmark is taken now and printed: a restore point to
 *      this minute (BAK-01, kept 30 days; `docs/runbooks/restore-db.md`).
 *   If either fails, nothing is migrated.
 *
 * The security-log database is never backed up by design (D-98); its
 * migrations need no gate.
 *
 * Env: CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID (the production deploy
 * token), and when migrations are pending B2_VERIFY_KEY_ID and
 * B2_VERIFY_APP_KEY (production's read-only Backblaze key). Prints counts and
 * the bookmark only, never data (CI logs are public).
 */
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { d1Query, ROOT, wrangler } from './lib/d1.ts';

const DATABASE = 'cg-production';
const target = { kind: 'remote', env: 'production' } as const;

function fail(message: string): never {
  console.error(`pre-migrate-production: ${message}; nothing was migrated.`);
  process.exit(1);
}

const files = readdirSync(path.join(ROOT, 'packages/core/migrations')).filter((f) =>
  f.endsWith('.sql'),
);

const hasTable = d1Query<{ n: number }>(
  target,
  "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'",
)[0]?.n;
if (hasTable === 0) {
  console.log('pre-migrate-production: new database (no migrations yet), nothing to back up.');
  process.exit(0);
}
const applied = new Set(
  d1Query<{ name: string }>(target, 'SELECT name FROM d1_migrations').map((r) => r.name),
);
const pending = files.filter((f) => !applied.has(f));
if (pending.length === 0) {
  console.log(`pre-migrate-production: no pending migrations (${applied.size} applied).`);
  process.exit(0);
}
console.log(`pre-migrate-production: ${pending.length} pending migration(s); checking backups.`);

// 1. The latest backups exist and are readable.
const verify = spawnSync(process.execPath, [path.join(ROOT, 'scripts/backup-verify.ts')], {
  cwd: ROOT,
  stdio: 'inherit',
  env: { ...process.env, BACKUP_ENV: 'production' },
});
if (verify.status !== 0) fail('backup:verify failed for production');

// 2. A restore point to this minute.
let bookmark: unknown;
try {
  const out = wrangler(['d1', 'time-travel', 'info', DATABASE, '--json']);
  bookmark = (JSON.parse(out.slice(out.indexOf('{'))) as { bookmark?: unknown }).bookmark;
} catch {
  bookmark = undefined;
}
if (typeof bookmark !== 'string' || bookmark.length === 0) {
  fail('could not take a Time Travel bookmark');
}
console.log(`pre-migrate-production: restore point before migrating: bookmark ${bookmark}`);
console.log(
  `  to undo: npx wrangler d1 time-travel restore ${DATABASE} --bookmark=${bookmark} (restore-db.md)`,
);
