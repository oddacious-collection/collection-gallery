/**
 * Bulk restore of private media from the Backblaze backup into an R2 bucket
 * (BAK-07; M7 step 6). Used for disaster recovery (a lost `media-private`)
 * and for moving the collection to production (D-69, D-113 (13)).
 *
 * - **Only adds.** A file already in the target is never overwritten and
 *   nothing is ever deleted. So running it again is always safe, and an
 *   interrupted run is resumed by running it again: what is already there,
 *   intact, is skipped.
 * - **Every file is checked against the SHA-1 that Backblaze recorded on
 *   upload** (the backup Worker computed it from the R2 bytes, D-47): the
 *   downloaded bytes are hashed before upload, and R2 is given the same
 *   SHA-1 so it refuses the upload if a single byte changed on the way
 *   (`R2PutOptions.sha1`). A file whose backup copy doesn't match is not
 *   uploaded and is counted.
 * - A file already in the target counts as restored only if its stored
 *   SHA-1 (or, for a file the app stored, its bytes) matches the backup. A
 *   different file under the same name is a conflict: left alone, counted.
 * - Public files are never restored: they are made again from the masters
 *   (Tools → Watermark → "Rebuild every public file", D-100).
 *
 * Reports counts only (no file names): keys of private files stay out of logs.
 * Runs in Node (scripts/restore-media.ts, through wrangler's bucket proxy) and
 * in workerd (tests); it needs only fetch, Web Crypto and an R2 bucket.
 */
import {
  bucketId,
  capReachedMessage,
  downloadFile,
  listFileNames,
  sha1OfBytes,
  type B2File,
  type B2Session,
  type Fetch,
} from './b2.ts';
import { MEDIA_PREFIX } from './run.ts';

/** The calls the restore makes on the target bucket. */
export type RestoreBucket = Pick<R2Bucket, 'head' | 'get' | 'put' | 'list'>;

export interface MediaRestoreOptions {
  /** Only these keys (the files a moved database points to); default: everything in the backup. */
  only?: ReadonlySet<string>;
  /** Files worked on at once (default 4). */
  concurrency?: number;
  /** Compare only: count what would be restored, upload nothing. */
  dryRun?: boolean;
  /** Stop after this many uploads (an interrupted run, in tests). */
  maxUploads?: number;
  /** After each file: how many are done of how many. */
  onProgress?: (done: number, total: number) => void;
  fetch?: Fetch;
}

export interface MediaRestoreReport {
  /** Current files in the backup. */
  inBackup: number;
  /** Files this run is responsible for (all, or those asked for that are in the backup). */
  selected: number;
  /** Asked for (`only`) but not in the backup. */
  missingFromBackup: number;
  /** Already in the target, the same file as the backup. */
  alreadyThere: number;
  /** Uploaded now (R2 checked each against the backup's SHA-1). */
  restored: number;
  /** Dry run: would be uploaded. */
  wouldRestore: number;
  /** The backup copy didn't match its recorded size or SHA-1 (twice): not uploaded. */
  corruptInBackup: number;
  /** The target holds a different file under the same name: left alone. */
  conflicts: number;
  /** Uploads or downloads that still failed after retries. */
  failed: number;
  /** Not attempted because `maxUploads` was reached. */
  notAttempted: number;
  /** The first failure's message (never a file name). */
  firstError: string | null;
  /** Bytes uploaded. */
  bytes: number;
}

/** The hex SHA-1 R2 holds for an object, if it was stored with one. */
function storedSha1(obj: R2Object): string | undefined {
  return obj.checksums?.toJSON?.().sha1?.toLowerCase();
}

async function targetKeys(bucket: RestoreBucket): Promise<Set<string>> {
  const out = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ limit: 1000, ...(cursor ? { cursor } : {}) });
    for (const o of page.objects) out.add(o.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

class CorruptBackup extends Error {}

/**
 * The SHA-1 Backblaze recorded, as 40 hex digits; undefined if it has none
 * ("none" for large files, which the backup never makes). A SHA-1 sent after
 * the data may be listed as `unverified:<hex>`.
 */
export function recordedSha1(file: Pick<B2File, 'contentSha1'>): string | undefined {
  const v = (file.contentSha1 ?? '').toLowerCase().replace(/^unverified:/, '');
  return /^[0-9a-f]{40}$/.test(v) ? v : undefined;
}

/** Whether the target's copy is the backup's file (by its stored SHA-1, or by its bytes). */
async function sameAsBackup(
  target: RestoreBucket,
  key: string,
  head: R2Object,
  file: B2File,
): Promise<boolean> {
  const want = recordedSha1(file);
  if (!want || head.size !== file.contentLength) return false;
  const sha1 = storedSha1(head);
  if (sha1 !== undefined) return sha1 === want;
  // Stored by the app, which records no SHA-1: compare the bytes.
  const obj = await target.get(key);
  return obj !== null && (await sha1OfBytes(new Uint8Array(await obj.arrayBuffer()))) === want;
}

/** The backup copy, checked against its recorded size and SHA-1 (one more try on a mismatch). */
async function verifiedDownload(
  s: B2Session,
  bucketName: string,
  file: B2File,
  f: Fetch,
): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt++) {
    const bytes = await downloadFile(s, bucketName, file.fileName, f);
    const want = recordedSha1(file);
    if (want && bytes.length === file.contentLength && (await sha1OfBytes(bytes)) === want)
      return bytes;
    if (attempt >= 2) throw new CorruptBackup('backup copy does not match its recorded SHA-1');
  }
}

/**
 * Restores the backup's private media into `target`. `backupBucket` is the
 * B2 bucket's name (e.g. `oddacioustreasures-com-staging-media-backups`).
 */
export async function restoreMedia(
  s: B2Session,
  backupBucket: string,
  target: RestoreBucket,
  opts: MediaRestoreOptions = {},
): Promise<MediaRestoreReport> {
  const f = opts.fetch ?? fetch;
  const listed = await listFileNames(s, await bucketId(s, backupBucket, f), MEDIA_PREFIX, f);
  const inBackup = new Map(listed.map((x) => [x.fileName.slice(MEDIA_PREFIX.length), x]));
  const wanted = opts.only ? [...opts.only] : [...inBackup.keys()];
  const selected = wanted.filter((k) => inBackup.has(k)).sort();
  const report: MediaRestoreReport = {
    inBackup: inBackup.size,
    selected: selected.length,
    missingFromBackup: wanted.length - selected.length,
    alreadyThere: 0,
    restored: 0,
    wouldRestore: 0,
    corruptInBackup: 0,
    conflicts: 0,
    failed: 0,
    notAttempted: 0,
    firstError: null,
    bytes: 0,
  };
  const present = await targetKeys(target);
  let uploadsLeft = opts.maxUploads ?? Infinity;
  let done = 0;
  const queue = [...selected];

  const one = async (key: string): Promise<void> => {
    const file = inBackup.get(key);
    if (!file) return;
    if (present.has(key)) {
      // Already there: the same file, or a different one that must stay.
      const head = await target.head(key);
      if (head && (await sameAsBackup(target, key, head, file))) report.alreadyThere++;
      else report.conflicts++;
      return;
    }
    if (opts.dryRun) {
      report.wouldRestore++;
      return;
    }
    if (uploadsLeft <= 0) {
      report.notAttempted++;
      return;
    }
    uploadsLeft--;
    let bytes: Uint8Array;
    try {
      bytes = await verifiedDownload(s, backupBucket, file, f);
    } catch (err) {
      if (err instanceof CorruptBackup) report.corruptInBackup++;
      else {
        report.failed++;
        const cap = capReachedMessage(err);
        if (cap !== undefined) {
          // A Backblaze spending cap refuses every further download today:
          // stop and say so. Running again later resumes (nothing is redone).
          report.firstError = cap;
          report.notAttempted += queue.length;
          queue.length = 0;
        } else report.firstError ??= errorText(err);
      }
      return;
    }
    try {
      const stored = await target.put(key, bytes, {
        httpMetadata: { contentType: file.contentType ?? 'application/octet-stream' },
        // R2 refuses the upload unless the bytes it received have this SHA-1.
        sha1: recordedSha1(file) ?? '',
      });
      if (!stored || storedSha1(stored) !== recordedSha1(file))
        throw new Error('R2 did not confirm the SHA-1');
      report.restored++;
      report.bytes += bytes.length;
    } catch (err) {
      report.failed++;
      report.firstError ??= errorText(err);
    }
  };

  const workers = Array.from({ length: Math.max(1, opts.concurrency ?? 4) }, async () => {
    for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
      await one(key);
      opts.onProgress?.(++done, selected.length);
    }
  });
  await Promise.all(workers);
  return report;
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 200);
}

/** Whether a report means every selected file is now in the target, intact. */
export function restoreComplete(r: MediaRestoreReport): boolean {
  return (
    r.missingFromBackup === 0 &&
    r.corruptInBackup === 0 &&
    r.conflicts === 0 &&
    r.failed === 0 &&
    r.notAttempted === 0 &&
    r.wouldRestore === 0 &&
    r.alreadyThere + r.restored === r.selected
  );
}

/**
 * The check after a restore: every selected file in the target carries the
 * backup's SHA-1 (as R2 recorded it on upload) and its size. Returns how many
 * do not (missing, different, or stored without a checksum).
 */
export async function verifyRestored(
  s: B2Session,
  backupBucket: string,
  target: RestoreBucket,
  only?: ReadonlySet<string>,
  f: Fetch = fetch,
): Promise<{ checked: number; bad: number }> {
  const listed = await listFileNames(s, await bucketId(s, backupBucket, f), MEDIA_PREFIX, f);
  let checked = 0;
  let bad = 0;
  for (const file of listed) {
    const key = file.fileName.slice(MEDIA_PREFIX.length);
    if (only && !only.has(key)) continue;
    checked++;
    const head = await target.head(key);
    if (!head || !(await sameAsBackup(target, key, head, file))) bad++;
  }
  return { checked, bad };
}
