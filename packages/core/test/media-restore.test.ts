/**
 * Bulk media restore from the Backblaze backup (BAK-07, M7 step 6) against a
 * fake, read-only B2 and a real R2 bucket inside workerd.
 */
import { env } from 'cloudflare:workers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  MEDIA_PREFIX,
  recordedSha1,
  restoreComplete,
  restoreMedia,
  retryPolicy,
  verifyRestored,
  authorize,
  type B2Session,
  type RestoreBucket,
} from '../src/backup/index.ts';

async function sha1(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

interface BackedUp {
  name: string;
  bytes: Uint8Array;
  sha1: string;
  contentType: string;
}

/** A read-only B2 holding a media backup: list, download, nothing else. */
let runs = 0;

class FakeBackup {
  files: BackedUp[] = [];
  /** Keys unique to this backup (test storage is shared within the file). */
  readonly run = `r${++runs}`;
  key = (i: number) => `${this.run}-key${i}`;
  downloads: string[] = [];
  /** Answer this many downloads of a file with a 503 first. */
  busy = new Map<string, number>();
  /** Answer downloads after this many with Backblaze's download-cap refusal. */
  capAfter = Infinity;

  async add(key: string, bytes: Uint8Array, contentType = 'image/jpeg'): Promise<void> {
    this.files.push({ name: `${MEDIA_PREFIX}${key}`, bytes, sha1: await sha1(bytes), contentType });
  }

  fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      });
    const op = url.pathname.split('/').pop() ?? '';
    if (op === 'b2_authorize_account')
      return json({
        accountId: 'acct',
        authorizationToken: 'tok',
        apiInfo: { storageApi: { apiUrl: 'https://api.fake', downloadUrl: 'https://dl.fake' } },
      });
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, string>) : {};
    if (op === 'b2_list_buckets')
      return json({
        buckets:
          body['bucketName'] === 'media-backups'
            ? [{ bucketId: 'bid-media', bucketName: 'media-backups' }]
            : [],
      });
    if (op === 'b2_list_file_names') {
      // Two pages, to follow pagination.
      const all = this.files
        .filter((x) => x.name.startsWith(body['prefix'] ?? ''))
        .sort((a, b) => a.name.localeCompare(b.name));
      const start = body['startFileName']
        ? all.findIndex((x) => x.name === body['startFileName'])
        : 0;
      const page = all.slice(start, start + 3);
      return json({
        files: page.map((x) => ({
          fileName: x.name,
          fileId: x.name,
          contentLength: x.bytes.length,
          contentSha1: x.sha1,
          contentType: x.contentType,
          uploadTimestamp: 0,
          action: 'upload',
        })),
        nextFileName: all[start + 3]?.name ?? null,
      });
    }
    if (url.host === 'dl.fake') {
      const name = decodeURIComponent(url.pathname.replace('/file/media-backups/', ''));
      this.downloads.push(name);
      if (this.downloads.length > this.capAfter)
        return json({ code: 'download_cap_exceeded', message: 'Cannot download file' }, 403);
      const left = this.busy.get(name) ?? 0;
      if (left > 0) {
        this.busy.set(name, left - 1);
        return json({ code: 'service_unavailable', message: 'busy' }, 503);
      }
      const f = this.files.find((x) => x.name === name);
      return f
        ? new Response(f.bytes as Uint8Array<ArrayBuffer>)
        : json({ code: 'not_found' }, 404);
    }
    return json({ code: 'bad_request', message: op }, 400);
  };
}

/** The test bucket, counting uploads (and optionally changing their bytes on the way). */
function counted(bucket: R2Bucket, mangle = false): RestoreBucket & { puts: number } {
  const wrapped = {
    puts: 0,
    head: (k: string) => bucket.head(k),
    get: ((k: string) => bucket.get(k)) as R2Bucket['get'],
    list: (o?: R2ListOptions) => bucket.list(o),
    put: ((k: string, v: Uint8Array, o?: R2PutOptions) => {
      wrapped.puts++;
      const bytes = mangle ? Uint8Array.from(v, (b, i) => (i === 0 ? b ^ 1 : b)) : v;
      return bucket.put(k, bytes, o);
    }) as unknown as R2Bucket['put'],
  };
  return wrapped;
}

const bytesOf = (n: number, seed: number) =>
  Uint8Array.from({ length: n }, (_, i) => (i * seed) % 251);

let session: B2Session;
const realDelay = retryPolicy.baseDelayMs;
beforeAll(async () => {
  retryPolicy.baseDelayMs = 0;
  session = await authorize('key', 'secret', new FakeBackup().fetch);
});
afterAll(() => {
  retryPolicy.baseDelayMs = realDelay;
});

async function backupOf(n: number): Promise<FakeBackup> {
  const b2 = new FakeBackup();
  for (let i = 0; i < n; i++)
    await b2.add(b2.key(i), bytesOf(1000 + i, i + 3), i === 0 ? 'video/mp4' : 'image/jpeg');
  return b2;
}

describe('bulk media restore (M7 step 6)', () => {
  it('restores every file with its type, each checked by R2 against the recorded SHA-1', async () => {
    const b2 = await backupOf(7);
    const target = counted(env.MEDIA_PRIVATE);
    const progress: number[] = [];
    const r = await restoreMedia(session, 'media-backups', target, {
      fetch: b2.fetch,
      onProgress: (d) => progress.push(d),
    });
    expect(r).toMatchObject({ inBackup: 7, selected: 7, restored: 7, alreadyThere: 0, failed: 0 });
    expect(restoreComplete(r)).toBe(true);
    expect(progress.at(-1)).toBe(7);
    const head = await env.MEDIA_PRIVATE.head(b2.key(0));
    expect(head?.httpMetadata?.contentType).toBe('video/mp4');
    expect(head?.checksums.toJSON().sha1).toBe(b2.files[0]?.sha1);
    const got = await env.MEDIA_PRIVATE.get(b2.key(3));
    expect(new Uint8Array(await (got as R2ObjectBody).arrayBuffer())).toEqual(b2.files[3]?.bytes);
    expect(await verifyRestored(session, 'media-backups', target, undefined, b2.fetch)).toEqual({
      checked: 7,
      bad: 0,
    });
  });

  it('an interrupted run carries on: what is already there is skipped, never uploaded twice', async () => {
    const b2 = await backupOf(6);
    const first = counted(env.MEDIA_PRIVATE);
    const r1 = await restoreMedia(session, 'media-backups', first, {
      fetch: b2.fetch,
      maxUploads: 2,
      concurrency: 1,
    });
    expect(r1).toMatchObject({ restored: 2, notAttempted: 4 });
    expect(restoreComplete(r1)).toBe(false);
    const second = counted(env.MEDIA_PRIVATE);
    const r2 = await restoreMedia(session, 'media-backups', second, { fetch: b2.fetch });
    expect(r2).toMatchObject({ alreadyThere: 2, restored: 4, conflicts: 0 });
    expect(second.puts).toBe(4);
    expect(restoreComplete(r2)).toBe(true);
    const third = counted(env.MEDIA_PRIVATE);
    const r3 = await restoreMedia(session, 'media-backups', third, { fetch: b2.fetch });
    expect(r3).toMatchObject({ alreadyThere: 6, restored: 0 });
    expect(third.puts).toBe(0);
  });

  it('a backup copy that does not match its recorded SHA-1 is not uploaded', async () => {
    const b2 = await backupOf(3);
    const bad = b2.files[1];
    if (!bad) throw new Error('fixture');
    bad.bytes = Uint8Array.from(bad.bytes, (b, i) => (i === 10 ? b ^ 0xff : b)); // a flipped byte
    const target = counted(env.MEDIA_PRIVATE);
    const r = await restoreMedia(session, 'media-backups', target, { fetch: b2.fetch });
    expect(r).toMatchObject({ restored: 2, corruptInBackup: 1 });
    expect(restoreComplete(r)).toBe(false);
    expect(await env.MEDIA_PRIVATE.head(b2.key(1))).toBeNull();
    // Downloaded twice before giving up (a bad transfer gets a second chance).
    expect(b2.downloads.filter((n) => n.endsWith(b2.key(1)))).toHaveLength(2);
    expect(await verifyRestored(session, 'media-backups', target, undefined, b2.fetch)).toEqual({
      checked: 3,
      bad: 1,
    });
  });

  it('R2 itself refuses a file that changed on the way (the SHA-1 goes with the upload)', async () => {
    const b2 = await backupOf(2);
    const r = await restoreMedia(session, 'media-backups', counted(env.MEDIA_PRIVATE, true), {
      fetch: b2.fetch,
    });
    expect(r).toMatchObject({ restored: 0, failed: 2 });
    expect(r.firstError).toBeTruthy();
    expect(r.firstError).not.toContain('key');
    expect(await env.MEDIA_PRIVATE.head(b2.key(0))).toBeNull();
  });

  it("stops at Backblaze's download cap and says so plainly; a later run resumes", async () => {
    const b2 = await backupOf(5);
    b2.capAfter = 2;
    const r = await restoreMedia(session, 'media-backups', counted(env.MEDIA_PRIVATE), {
      fetch: b2.fetch,
      concurrency: 1,
    });
    // Two restored, the third refused (not retried), the other two not tried.
    expect(r).toMatchObject({ restored: 2, failed: 1, notAttempted: 2 });
    expect(b2.downloads).toHaveLength(3);
    expect(r.firstError).toMatch(/download cap is reached.*Caps & Alerts/);
    expect(restoreComplete(r)).toBe(false);
    b2.capAfter = Infinity;
    const again = await restoreMedia(session, 'media-backups', counted(env.MEDIA_PRIVATE), {
      fetch: b2.fetch,
    });
    expect(again).toMatchObject({ alreadyThere: 2, restored: 3 });
    expect(restoreComplete(again)).toBe(true);
  });

  it('never overwrites: a different file under the same name is a conflict, left alone', async () => {
    const b2 = await backupOf(3);
    // Stored by the app (no SHA-1 recorded): one identical, one different.
    await env.MEDIA_PRIVATE.put(b2.key(0), b2.files[0]?.bytes ?? new Uint8Array());
    await env.MEDIA_PRIVATE.put(b2.key(1), bytesOf(1001, 99));
    const target = counted(env.MEDIA_PRIVATE);
    const r = await restoreMedia(session, 'media-backups', target, { fetch: b2.fetch });
    expect(r).toMatchObject({ alreadyThere: 1, conflicts: 1, restored: 1 });
    expect(target.puts).toBe(1);
    const kept = await env.MEDIA_PRIVATE.get(b2.key(1));
    expect(new Uint8Array(await (kept as R2ObjectBody).arrayBuffer())).toEqual(bytesOf(1001, 99));
    expect(restoreComplete(r)).toBe(false);
  });

  it('only the keys asked for; ones missing from the backup are counted', async () => {
    const b2 = await backupOf(5);
    const target = counted(env.MEDIA_PRIVATE);
    const only = new Set([b2.key(1), b2.key(3), 'not-backed-up']);
    const r = await restoreMedia(session, 'media-backups', target, { fetch: b2.fetch, only });
    expect(r).toMatchObject({ inBackup: 5, selected: 2, restored: 2, missingFromBackup: 1 });
    expect(restoreComplete(r)).toBe(false);
    expect(await env.MEDIA_PRIVATE.head(b2.key(0))).toBeNull();
    expect(await verifyRestored(session, 'media-backups', target, only, b2.fetch)).toEqual({
      checked: 2,
      bad: 0,
    });
  });

  it('a dry run uploads nothing and downloads nothing', async () => {
    const b2 = await backupOf(4);
    const target = counted(env.MEDIA_PRIVATE);
    const r = await restoreMedia(session, 'media-backups', target, {
      fetch: b2.fetch,
      dryRun: true,
    });
    expect(r).toMatchObject({ wouldRestore: 4, restored: 0 });
    expect(target.puts).toBe(0);
    expect(b2.downloads).toHaveLength(0);
  });

  it('Backblaze being busy is retried', async () => {
    const b2 = await backupOf(2);
    b2.busy.set(`${MEDIA_PREFIX}${b2.key(1)}`, 2);
    const r = await restoreMedia(session, 'media-backups', counted(env.MEDIA_PRIVATE), {
      fetch: b2.fetch,
    });
    expect(r).toMatchObject({ restored: 2, failed: 0 });
  });

  it('reads the recorded SHA-1 strictly', () => {
    const hex = 'a'.repeat(40);
    expect(recordedSha1({ contentSha1: hex })).toBe(hex);
    expect(recordedSha1({ contentSha1: `unverified:${hex.toUpperCase()}` })).toBe(hex);
    expect(recordedSha1({ contentSha1: 'none' })).toBeUndefined();
    expect(recordedSha1({})).toBeUndefined();
  });
});
