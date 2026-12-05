/**
 * `npm run restore:media` end to end (BAK-07, M7 step 6): the real command
 * (scripts/restore-media.ts) through wrangler's bucket proxy into a bucket in
 * a throw-away local state folder, from a fake read-only Backblaze. No
 * browser involved; it runs once, in the first project that picks it up.
 * The run against real Backblaze and a real scratch bucket is
 * `npm run restore:media -- --scratch` (docs/runbooks/restore-media.md).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getPlatformProxy } from 'wrangler';
import { expect, test } from './test.ts';
import { parseArgs, runRestoreMedia, UsageError } from '../../scripts/restore-media.ts';

test.skip(({ browserName }) => browserName !== 'webkit', 'not a browser test: runs once');
test.describe.configure({ timeout: 120_000 });

async function sha1(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A read-only Backblaze holding `media-private/<key>` files. */
async function fakeBackup(files: Record<string, Uint8Array>) {
  const listed = await Promise.all(
    Object.entries(files).map(async ([key, bytes]) => ({
      fileName: `media-private/${key}`,
      fileId: key,
      contentLength: bytes.length,
      contentSha1: await sha1(bytes),
      contentType: 'image/jpeg',
      uploadTimestamp: 0,
      action: 'upload',
    })),
  );
  const seen: string[] = [];
  const fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(String(input));
    seen.push(url.host);
    const json = (body: unknown) => Response.json(body);
    if (url.pathname.endsWith('/b2_authorize_account'))
      return json({
        accountId: 'a',
        authorizationToken: 't',
        apiInfo: { storageApi: { apiUrl: 'https://api.fake', downloadUrl: 'https://dl.fake' } },
      });
    if (url.pathname.endsWith('/b2_list_buckets'))
      return json({ buckets: [{ bucketId: 'b', bucketName: 'media-backups' }] });
    if (url.pathname.endsWith('/b2_list_file_names'))
      return json({ files: listed, nextFileName: null });
    const key = decodeURIComponent(url.pathname.split('/').pop() ?? '');
    const bytes = files[key];
    return bytes
      ? new Response(bytes as Uint8Array<ArrayBuffer>)
      : new Response('', { status: 404 });
  };
  return { fetch, seen };
}

const FILES = {
  aaa1: new Uint8Array([1, 2, 3, 4]),
  bbb2: new TextEncoder().encode('a document'),
  ccc3: Uint8Array.from({ length: 5000 }, (_, i) => i % 256),
};

test('restores into a bucket, resumes after an interruption, and checks every file', async () => {
  const state = mkdtempSync(path.join(tmpdir(), 'cg-restore-e2e-'));
  const b2 = await fakeBackup(FILES);
  const log: string[] = [];
  const deps = { keyId: 'k', appKey: 's', fetch: b2.fetch, log: (l: string) => log.push(l) };
  const args = parseArgs([
    '--to',
    'cg-media-private-e2e',
    '--from',
    'media-backups',
    '--local',
    '--persist-to',
    state,
  ]);
  try {
    // Interrupted after one upload: not complete, and says how to carry on.
    expect(await runRestoreMedia(args, { ...deps, maxUploads: 1 })).toBe(false);
    expect(log.join('\n')).toContain('carries on where it stopped');
    // Run again: the rest are restored, the first is recognised.
    log.length = 0;
    expect(await runRestoreMedia(args, deps)).toBe(true);
    const text = log.join('\n');
    expect(text).toContain('1 already in the bucket and identical; 2 restored now');
    expect(text).toContain('checked 3 files');
    // Counts only: no file names in the output.
    for (const key of Object.keys(FILES)) expect(text).not.toContain(key);
    // Only the fake Backblaze was called (R2 went through the local proxy).
    expect(new Set(b2.seen)).toEqual(new Set(['api.backblazeb2.com', 'api.fake', 'dl.fake']));

    // The files are really there, byte for byte.
    const dir = mkdtempSync(path.join(tmpdir(), 'cg-restore-e2e-cfg-'));
    const config = path.join(dir, 'wrangler.jsonc');
    writeFileSync(
      config,
      JSON.stringify({
        name: 'check',
        compatibility_date: '2026-11-01',
        r2_buckets: [{ binding: 'B', bucket_name: 'cg-media-private-e2e' }],
      }),
    );
    const proxy = await getPlatformProxy<{ B: R2Bucket }>({
      configPath: config,
      envFiles: [],
      remoteBindings: false,
      persist: { path: path.join(state, 'v3') },
    });
    try {
      for (const [key, bytes] of Object.entries(FILES)) {
        const obj = await proxy.env.B.get(key);
        expect(new Uint8Array(await (obj as R2ObjectBody).arrayBuffer())).toEqual(bytes);
        expect(obj?.httpMetadata?.contentType).toBe('image/jpeg');
      }
    } finally {
      await proxy.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('the scratch drill restores, checks and empties its bucket', async () => {
  const state = mkdtempSync(path.join(tmpdir(), 'cg-restore-e2e-'));
  const b2 = await fakeBackup(FILES);
  const log: string[] = [];
  try {
    const ok = await runRestoreMedia(
      parseArgs(['--scratch', '--from', 'media-backups', '--local', '--persist-to', state]),
      { keyId: 'k', appKey: 's', fetch: b2.fetch, log: (l) => log.push(l) },
    );
    expect(ok).toBe(true);
    expect(log.join('\n')).toMatch(
      /restored now[\s\S]*checked 3 files[\s\S]*emptied the scratch bucket \(3 files\)/,
    );
  } finally {
    rmSync(state, { recursive: true, force: true });
  }
});

test('refuses public buckets and unclear targets', () => {
  expect(() => parseArgs(['--to', 'cg-media-public-production'])).toThrow(UsageError);
  expect(() => parseArgs([])).toThrow(UsageError);
  expect(() => parseArgs(['--to', 'x', '--scratch'])).toThrow(UsageError);
  expect(() => parseArgs(['--to', 'Not_A_Bucket'])).toThrow(UsageError);
  expect(parseArgs(['--to', 'cg-media-private-production']).to).toBe('cg-media-private-production');
});
