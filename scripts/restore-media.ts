/**
 * `npm run restore:media` (BAK-07, M7 step 6): restores the private media
 * (photo and video masters, documents, caption files, inbox originals) from
 * the Backblaze backup into an R2 bucket, checking every file against the
 * SHA-1 Backblaze recorded. Core logic: packages/core/src/backup/media-restore.ts.
 *
 *   --to <bucket>      restore into this R2 bucket (e.g. cg-media-private-production)
 *   --scratch          restore into a new scratch bucket `cg-restore-scratch-<time>`,
 *                      check every file, then empty and delete it (the media
 *                      half of the restore drill). `--keep` keeps it.
 *   --only <file>      only the keys listed in this file (one per line): the
 *                      files a moved database points to. Default: everything.
 *   --dry-run          compare only: say how many files would be restored.
 *   --from <bucket>    the B2 media-backup bucket (default: $B2_MEDIA_BUCKET, else staging's).
 *   --local            the bucket in local state (.wrangler/state, or
 *                      `--persist-to <dir>`), for tests and local runs.
 *
 * Safe to run again at any time: it only adds files that are missing, never
 * overwrites or deletes, so an interrupted run carries on where it stopped.
 * It refuses public buckets (public files are made again from the masters:
 * Tools → Watermark → "Rebuild every public file").
 *
 * Reaches R2 through wrangler's bucket proxy, signed in as you (`wrangler
 * login`): no R2 key needed. Reads Backblaze with a read-only key.
 * Prints counts only, never file names.
 *
 * Env: B2_VERIFY_KEY_ID, B2_VERIFY_APP_KEY (a read-only Backblaze key).
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getPlatformProxy } from 'wrangler';
import {
  authorize,
  restoreComplete,
  restoreMedia,
  verifyRestored,
  type Fetch,
  type MediaRestoreReport,
  type RestoreBucket,
} from '../packages/core/src/backup/index.ts';

const ROOT = path.join(import.meta.dirname, '..');
export const DEFAULT_BACKUP_BUCKET = 'oddacioustreasures-com-staging-media-backups';
/** R2 bucket names: 3–63 lowercase letters, digits and hyphens. */
const BUCKET_NAME = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

export interface RestoreArgs {
  to?: string;
  scratch: boolean;
  keep: boolean;
  only?: string;
  dryRun: boolean;
  from: string;
  local: boolean;
  persistTo?: string;
}

export class UsageError extends Error {}

export function parseArgs(argv: string[]): RestoreArgs {
  const value = (flag: string): string | undefined => {
    const i = argv.indexOf(flag);
    if (i < 0) return undefined;
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) throw new UsageError(`${flag} needs a value`);
    return v;
  };
  const args: RestoreArgs = {
    scratch: argv.includes('--scratch'),
    keep: argv.includes('--keep'),
    dryRun: argv.includes('--dry-run'),
    local: argv.includes('--local'),
    from: value('--from') ?? process.env['B2_MEDIA_BUCKET'] ?? DEFAULT_BACKUP_BUCKET,
  };
  const to = value('--to');
  const only = value('--only');
  const persistTo = value('--persist-to');
  if (to !== undefined) args.to = to;
  if (only !== undefined) args.only = only;
  if (persistTo !== undefined) args.persistTo = persistTo;
  if (args.scratch === (args.to !== undefined))
    throw new UsageError('give either --to <bucket> or --scratch');
  if (args.to !== undefined) {
    if (!BUCKET_NAME.test(args.to)) throw new UsageError('--to: not a bucket name');
    // Public files are never restored: they are made again from the masters.
    if (/public/.test(args.to))
      throw new UsageError(
        'refusing a public bucket: public files are rebuilt from the masters (Tools → Watermark)',
      );
  }
  return args;
}

/** The keys in an `--only` file: one per line, blank lines and spaces ignored. */
export function readKeys(file: string): Set<string> {
  return new Set(
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0),
  );
}

function wrangler(args: string[]): string {
  return execFileSync(
    process.execPath,
    [path.join(ROOT, 'node_modules/wrangler/bin/wrangler.js'), ...args],
    { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
}

/** A bucket binding from Node: the real bucket (remote) or one in local state. */
export async function openBucket(
  name: string,
  local: boolean,
  persistTo: string | undefined,
): Promise<{ bucket: R2Bucket; dispose: () => Promise<void> }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'cg-restore-media-'));
  const config = path.join(dir, 'wrangler.jsonc');
  writeFileSync(
    config,
    JSON.stringify({
      name: 'cg-restore-media',
      compatibility_date: '2026-11-01',
      r2_buckets: [{ binding: 'TARGET', bucket_name: name, remote: !local }],
    }),
  );
  const proxy = await getPlatformProxy<{ TARGET: R2Bucket }>({
    configPath: config,
    envFiles: [],
    remoteBindings: !local,
    persist: local
      ? { path: path.join(persistTo ?? path.join(ROOT, '.wrangler/state'), 'v3') }
      : false,
  });
  return {
    bucket: proxy.env.TARGET,
    dispose: async () => {
      await proxy.dispose();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function emptyBucket(bucket: R2Bucket): Promise<number> {
  let n = 0;
  for (;;) {
    const page = await bucket.list({ limit: 1000 });
    if (page.objects.length === 0) return n;
    await bucket.delete(page.objects.map((o) => o.key));
    n += page.objects.length;
  }
}

export function describeReport(r: MediaRestoreReport): string[] {
  const lines = [
    `${r.inBackup} files in the backup; ${r.selected} to restore${r.missingFromBackup ? `; ${r.missingFromBackup} asked for but NOT in the backup` : ''}`,
    `${r.alreadyThere} already in the bucket and identical; ${r.restored} restored now (${(r.bytes / 1e6).toFixed(1)} MB)`,
  ];
  if (r.wouldRestore) lines.push(`dry run: ${r.wouldRestore} would be restored`);
  if (r.corruptInBackup)
    lines.push(`${r.corruptInBackup} backup copies don't match their recorded SHA-1: not restored`);
  if (r.conflicts)
    lines.push(`${r.conflicts} names already hold a DIFFERENT file in the bucket: left alone`);
  if (r.failed)
    lines.push(`${r.failed} failed after retries (first: ${r.firstError ?? 'unknown'})`);
  if (r.notAttempted) lines.push(`${r.notAttempted} not attempted (stopped early)`);
  return lines;
}

export interface RestoreDeps {
  keyId: string;
  appKey: string;
  fetch?: Fetch;
  log?: (line: string) => void;
  /** Tests: stop after this many uploads (an interrupted run). */
  maxUploads?: number;
}

/** Runs the restore; returns whether every selected file is in the bucket, checked. */
export async function runRestoreMedia(args: RestoreArgs, deps: RestoreDeps): Promise<boolean> {
  const log = deps.log ?? ((l: string) => console.log(l));
  const f = deps.fetch ?? fetch;
  const only = args.only ? readKeys(args.only) : undefined;
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const name = args.to ?? `cg-restore-scratch-${stamp}`;
  const where = args.local ? 'local state' : 'Cloudflare';

  if (args.scratch && !args.local) {
    wrangler(['r2', 'bucket', 'create', name]);
    log(`ok   created the scratch bucket ${name} (nothing live is touched)`);
  }
  let opened: Awaited<ReturnType<typeof openBucket>> | undefined;
  try {
    opened = await openBucket(name, args.local, args.persistTo);
    const target: RestoreBucket = opened.bucket;
    const s = await authorize(deps.keyId, deps.appKey, f);
    log(
      `...  restoring into ${name} (${where}) from ${args.from}${only ? `, ${only.size} keys asked for` : ''}`,
    );
    let last = 0;
    const report = await restoreMedia(s, args.from, target, {
      fetch: f,
      dryRun: args.dryRun,
      ...(only ? { only } : {}),
      ...(deps.maxUploads !== undefined ? { maxUploads: deps.maxUploads } : {}),
      onProgress: (done, total) => {
        if (done - last >= 100 || done === total) {
          last = done;
          log(`...  ${done} of ${total}`);
        }
      },
    });
    for (const line of describeReport(report)) log(`     ${line}`);
    if (args.dryRun) {
      const clean = report.missingFromBackup === 0 && report.conflicts === 0;
      log(`${clean ? 'ok  ' : 'FAIL'} dry run: nothing was uploaded`);
      return clean;
    }
    const complete = restoreComplete(report);
    const check = await verifyRestored(s, args.from, target, only, f);
    const ok = complete && check.bad === 0;
    log(
      `${check.bad === 0 ? 'ok  ' : 'FAIL'} checked ${check.checked} files in the bucket against the backup's SHA-1: ${check.bad} differ or are missing`,
    );
    log(
      ok
        ? `\nmedia restore complete: every file is in ${name}, checked.`
        : '\nmedia restore NOT complete. Running it again carries on where it stopped (nothing is overwritten).',
    );
    return ok;
  } finally {
    if (args.scratch && opened && !args.keep) {
      const removed = await emptyBucket(opened.bucket);
      log(`ok   emptied the scratch bucket (${removed} files)`);
    }
    await opened?.dispose();
    if (args.scratch && !args.local && !args.keep) {
      try {
        wrangler(['r2', 'bucket', 'delete', name]);
        log('ok   scratch bucket deleted');
      } catch {
        log(`FAIL could not delete the scratch bucket ${name}; delete it in the dashboard (R2)`);
      }
    } else if (args.scratch && args.keep) {
      log(`kept the scratch bucket ${name} (--keep); delete it when done`);
    }
  }
}

if (import.meta.main) {
  try {
    const args = parseArgs(process.argv.slice(2));
    const keyId = process.env['B2_VERIFY_KEY_ID']?.trim();
    const appKey = process.env['B2_VERIFY_APP_KEY']?.trim();
    if (!keyId || !appKey) throw new UsageError('missing B2_VERIFY_KEY_ID / B2_VERIFY_APP_KEY');
    process.exit((await runRestoreMedia(args, { keyId, appKey })) ? 0 : 1);
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`restore-media: ${err.message}`);
      process.exit(2);
    }
    // Wrangler's own error line says what went wrong (it names no secrets).
    const stderr = String((err as { stderr?: unknown }).stderr ?? '');
    const why =
      stderr
        .split('\n')
        .find((l) => /error/i.test(l))
        ?.trim()
        .slice(0, 300) ?? (err instanceof Error ? err.message.split('\n')[0] : 'unknown error');
    console.error(`restore-media stopped: ${why}`);
    process.exit(1);
  }
}
