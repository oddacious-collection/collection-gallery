/**
 * The full archive download (IMP-07, D-72; M2 step 7): which files go in,
 * how they are named and split into parts, and that each part is a valid
 * zip (read back with the importer's strict, CRC-checking reader) holding
 * the database export and every file byte for byte.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import {
  type ArchiveFile,
  archivePartStream,
  planArchive,
  recordArchiveDownload,
  safeFileName,
  splitIntoParts,
} from '../src/admin/archive.ts';
import { createItem, trashItem } from '../src/admin/items.ts';
import { parseExport } from '../src/backup/export.ts';
import { randomKey, ulid } from '../src/ids.ts';
import { bytesSource, readZipDirectory, readZipEntry } from '../src/import/zip.ts';
import { ACTOR, count, insertMedia } from './db-helpers.ts';

let n = 0;
const uniq = () => `${Date.now().toString(36)}${(n++).toString(36)}`;
const bytes = (len: number, seed = 1) => {
  const b = new Uint8Array(len);
  for (let i = 0; i < len; i++) b[i] = (i * 31 + seed) & 255;
  return b;
};

async function put(key: string, body: Uint8Array, contentType: string) {
  await env.MEDIA_PRIVATE.put(key, body, { httpMetadata: { contentType } });
}

async function originalKey(mediaId: string): Promise<string> {
  const row = await env.DB.prepare('SELECT original_key AS k FROM media WHERE id = ?')
    .bind(mediaId)
    .first<{ k: string }>();
  if (!row) throw new Error('no media');
  return row.k;
}

/** An item with two photos (in the bucket), a caption file and a document. */
async function fixture() {
  const slug = `arch-${uniq()}`;
  const item = await createItem(env.DB, { title: 'Archive test', slug }, ACTOR);
  const m1 = await insertMedia(item.id, 0);
  const m2 = await insertMedia(item.id, 1);
  const k1 = await originalKey(m1);
  const k2 = await originalKey(m2);
  const photo1 = bytes(300_000, 1);
  const photo2 = bytes(1234, 2);
  await put(k1, photo1, 'image/jpeg');
  await put(k2, photo2, 'image/jpeg');
  const captionsKey = randomKey();
  await env.DB.prepare('UPDATE media SET captions_key = ? WHERE id = ?')
    .bind(captionsKey, m2)
    .run();
  await put(captionsKey, new TextEncoder().encode('0:01 - 0:03 Hello'), 'text/plain');
  const docKey = randomKey();
  await env.DB.prepare(
    `INSERT INTO documents (id, item_id, key, filename, mime, size, created_at)
     VALUES (?, ?, ?, ?, 'application/pdf', 5, ?)`,
  )
    .bind(ulid(), item.id, docKey, '../Certificate: Météorite.pdf', new Date().toISOString())
    .run();
  await put(docKey, bytes(5, 3), 'application/pdf');
  return { item, slug, k1, k2, captionsKey, docKey, photo1, photo2 };
}

const fileByKey = (files: readonly ArchiveFile[], key: string) => {
  const f = files.find((x) => x.key === key);
  if (!f) throw new Error(`not planned: ${key}`);
  return f;
};

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  const out = new Uint8Array(chunks.reduce((s, c) => s + c.length, 0));
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

/** The zip's entries by name, each read (and CRC-checked) by the importer's reader. */
async function unzip(zip: Uint8Array): Promise<Map<string, Uint8Array>> {
  const src = bytesSource(zip);
  const out = new Map<string, Uint8Array>();
  for (const e of await readZipDirectory(src)) out.set(e.name, await readZipEntry(src, e));
  return out;
}

describe('file names', () => {
  it('makes names safe to unpack anywhere', () => {
    expect(safeFileName('../../etc/passwd')).toBe('_.._etc_passwd');
    expect(safeFileName('C:\\Windows\\x.pdf')).toBe('C__Windows_x.pdf');
    expect(safeFileName('Certificat météorite.pdf')).toBe('Certificat météorite.pdf');
    expect(safeFileName('...')).toBe('file');
    expect(safeFileName('')).toBe('file');
    const long = safeFileName(`${'a'.repeat(300)}.pdf`);
    expect(long).toHaveLength(100);
    expect(long.endsWith('.pdf')).toBe(true);
    // Windows drops trailing dots and spaces, and won't create device names.
    expect(safeFileName('report.')).toBe('report');
    expect(safeFileName('notes . ')).toBe('notes');
    expect(safeFileName('CON.pdf')).toBe('_CON.pdf');
    expect(safeFileName('nul')).toBe('_nul');
    expect(safeFileName('console.pdf')).toBe('console.pdf');
  });
});

describe('parts', () => {
  const f = (size: number): ArchiveFile => ({
    key: uniq(),
    path: uniq(),
    size,
    uploaded: new Date(),
    role: 'other',
  });
  it('fills each part up to the limit, in order', () => {
    expect(splitIntoParts([f(3), f(3), f(3)], 5).map((p) => p.bytes)).toEqual([3, 3, 3]);
    expect(splitIntoParts([f(2), f(2), f(2)], 5).map((p) => p.files.length)).toEqual([2, 1]);
    expect(splitIntoParts([f(1), f(9), f(1)], 5).map((p) => p.bytes)).toEqual([1, 9, 1]);
  });
  it('always has a part 1, even with no files (it holds the database)', () => {
    expect(splitIntoParts([], 5)).toEqual([{ n: 1, files: [], bytes: 0 }]);
  });
});

describe('plan', () => {
  it('names every file by what it belongs to', async () => {
    const fx = await fixture();
    const orphan = randomKey();
    await put(orphan, bytes(10), 'image/webp');
    const inboxKey = randomKey();
    const inboxId = ulid();
    await env.DB.prepare(
      `INSERT INTO inbox_photos (id, parts, width, height, created_at) VALUES (?, ?, 10, 10, ?)`,
    )
      .bind(
        inboxId,
        JSON.stringify([{ name: 'original', key: inboxKey }]),
        new Date().toISOString(),
      )
      .run();
    await put(inboxKey, bytes(10), 'image/jpeg');

    const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, new Date());
    const files = plan.parts.flatMap((p) => p.files);
    expect(fileByKey(files, fx.k1)).toMatchObject({
      path: `items/${fx.slug}/01-photo.jpg`,
      role: 'original',
      itemId: fx.item.id,
      size: 300_000,
    });
    expect(fileByKey(files, fx.k2).path).toBe(`items/${fx.slug}/02-photo.jpg`);
    expect(fileByKey(files, fx.captionsKey)).toMatchObject({
      path: `items/${fx.slug}/02-photo-captions.txt`,
      role: 'captions',
    });
    expect(fileByKey(files, fx.docKey)).toMatchObject({
      path: `items/${fx.slug}/documents/_Certificate_ Météorite.pdf`,
      role: 'document',
    });
    expect(fileByKey(files, inboxKey)).toMatchObject({
      path: `inbox/${inboxId}-${inboxKey}.jpg`,
      role: 'inbox',
    });
    expect(fileByKey(files, orphan)).toMatchObject({ path: `other/${orphan}.webp`, role: 'other' });
    // Sorted by path, every path unique, nothing traversing out of the zip.
    const paths = files.map((x) => x.path);
    expect(paths).toEqual([...paths].sort());
    expect(new Set(paths).size).toBe(paths.length);
    expect(paths.every((p) => !p.startsWith('/') && !p.split('/').includes('..'))).toBe(true);
    expect(plan.fileCount).toBe(files.length);
    expect(plan.totalBytes).toBe(files.reduce((s, x) => s + x.size, 0));
  });

  it('puts the files of trashed items under trash/', async () => {
    const fx = await fixture();
    await trashItem(env.DB, fx.item.id, ACTOR);
    const files = (await planArchive(env.DB, env.MEDIA_PRIVATE, new Date())).parts.flatMap(
      (p) => p.files,
    );
    expect(fileByKey(files, fx.k1)).toMatchObject({
      path: `trash/items/${fx.slug}/01-photo.jpg`,
      trashed: true,
    });
  });

  it('never gives two files names that differ only in case (one would overwrite the other)', async () => {
    const fx = await fixture();
    const keys: string[] = [];
    for (const name of ['Receipt.PDF', 'receipt.pdf']) {
      const key = randomKey();
      keys.push(key);
      await env.DB.prepare(
        `INSERT INTO documents (id, item_id, key, filename, mime, size, created_at)
         VALUES (?, ?, ?, ?, 'application/pdf', 5, ?)`,
      )
        .bind(ulid(), fx.item.id, key, name, new Date().toISOString())
        .run();
      await put(key, bytes(5, 4), 'application/pdf');
    }
    const files = (await planArchive(env.DB, env.MEDIA_PRIVATE, new Date())).parts.flatMap(
      (p) => p.files,
    );
    const paths = keys.map((k) => fileByKey(files, k).path.toLowerCase());
    expect(new Set(paths).size).toBe(2);
  });

  it('leaves out files uploaded after the snapshot; the fingerprint follows the files', async () => {
    await fixture();
    const at = new Date();
    const before = await planArchive(env.DB, env.MEDIA_PRIVATE, at);
    expect(before.fileCount).toBeGreaterThan(0);
    await new Promise((r) => setTimeout(r, 10));
    const late = randomKey();
    await put(late, bytes(10), 'image/jpeg');
    const again = await planArchive(env.DB, env.MEDIA_PRIVATE, at);
    expect(again.parts.flatMap((p) => p.files).some((f) => f.key === late)).toBe(false);
    expect(again.fingerprint).toBe(before.fingerprint);
    // A file deleted for good changes the fingerprint (the download is refused).
    const gone = before.parts.flatMap((p) => p.files)[0];
    if (!gone) throw new Error('nothing planned');
    await env.MEDIA_PRIVATE.delete(gone.key);
    expect((await planArchive(env.DB, env.MEDIA_PRIVATE, at)).fingerprint).not.toBe(
      before.fingerprint,
    );
  });
});

describe('zip', () => {
  it('part 1 holds the readme, manifest, database and every file byte for byte', async () => {
    const fx = await fixture();
    const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, new Date());
    expect(plan.parts).toHaveLength(1);
    const entries = await unzip(
      await readAll(archivePartStream(env.DB, env.MEDIA_PRIVATE, plan, 1, { siteName: 'Test' })),
    );
    expect(new TextDecoder().decode(entries.get('README.txt'))).toContain('Test: full archive');
    const db = parseExport(new TextDecoder().decode(entries.get('database.json')));
    expect(db.tables['items']?.rows.length).toBeGreaterThan(0);
    expect(Object.keys(db.tables)).not.toContain('search_index');
    const man = JSON.parse(new TextDecoder().decode(entries.get('manifest.json'))) as {
      fingerprint: string;
      files: { path: string; key: string; part: number }[];
    };
    expect(man.fingerprint).toBe(plan.fingerprint);
    expect(man.files).toHaveLength(plan.fileCount);
    for (const f of plan.parts[0]?.files ?? []) expect(entries.has(f.path), f.path).toBe(true);
    expect(entries.get(`items/${fx.slug}/01-photo.jpg`)).toEqual(fx.photo1);
    expect(entries.get(`items/${fx.slug}/02-photo.jpg`)).toEqual(fx.photo2);
  });

  it('splits into parts; later parts hold only their files', async () => {
    await fixture();
    const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, new Date(), 200_000);
    expect(plan.parts.length).toBeGreaterThan(1);
    const seen = new Set<string>();
    for (const p of plan.parts) {
      const entries = await unzip(
        await readAll(archivePartStream(env.DB, env.MEDIA_PRIVATE, plan, p.n, { siteName: 'T' })),
      );
      expect(entries.has('database.json')).toBe(p.n === 1);
      for (const f of p.files) {
        expect(entries.get(f.path)?.length, f.path).toBe(f.size);
        seen.add(f.path);
      }
    }
    expect(seen.size).toBe(plan.fileCount);
  });

  it('notes a file deleted while the part was being made, instead of failing', async () => {
    const fx = await fixture();
    const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, new Date());
    await env.MEDIA_PRIVATE.delete(fx.k2);
    const entries = await unzip(
      await readAll(archivePartStream(env.DB, env.MEDIA_PRIVATE, plan, 1, { siteName: 'T' })),
    );
    expect(entries.has(`items/${fx.slug}/02-photo.jpg`)).toBe(false);
    expect(new TextDecoder().decode(entries.get('MISSING-part-1.txt'))).toContain(
      `items/${fx.slug}/02-photo.jpg`,
    );
  });

  it('records each download in the audit log', async () => {
    const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, new Date());
    await recordArchiveDownload(env.DB, plan, 1, ACTOR);
    expect(
      await count(
        'audit_log',
        "action = 'archive.download' AND target_type = 'archive' AND target_id = ?",
        plan.fingerprint,
      ),
    ).toBe(1);
  });

  it('refuses a part that does not exist', async () => {
    const plan = await planArchive(env.DB, env.MEDIA_PRIVATE, new Date());
    expect(() =>
      archivePartStream(env.DB, env.MEDIA_PRIVATE, plan, plan.parts.length + 1, { siteName: 'T' }),
    ).toThrow();
  });
});
