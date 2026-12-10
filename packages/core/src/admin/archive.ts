/**
 * The full archive download (IMP-07, D-72; M2 step 7).
 *
 * Everything the owner would need to start again, streamed as zip files
 * while they are built: the database as JSON (the backup's table-by-table
 * export, D-47) and every file in the private bucket as uploaded (photo and
 * video masters, caption sources, documents, inbox photos), stored without
 * recompression.
 *
 * Parts: fflate writes zips with 32-bit sizes and offsets (no ZIP64), so one
 * zip must stay under 4 GiB. Files are split into parts of at most
 * PART_MAX_BYTES in a fixed order; part 1 also holds README.txt,
 * manifest.json and database.json. Each part is its own request, which also
 * keeps the CPU each request spends on checksums small (~600 MB/s measured).
 *
 * The file list is the private bucket as it was at the snapshot time `at`
 * (files uploaded later are left out). A fingerprint of that list travels
 * with every download link: if a file has gone since (a purge), the part is
 * refused rather than shifting files between parts unnoticed.
 */
import { drizzle } from 'drizzle-orm/d1';
import { Zip, ZipPassThrough } from 'fflate';
import { exportDatabase } from '../backup/export.ts';
import { audit, run } from './db-util.ts';
import { DomainError } from './domain-error.ts';

/** Largest part, in bytes of file data (the zip adds a few bytes per file). */
export const PART_MAX_BYTES = 2 * 1024 ** 3;

export interface ArchiveFile {
  /** Key in the private bucket. */
  key: string;
  /** Path inside the zip. */
  path: string;
  size: number;
  uploaded: Date;
  /** What it is, for the manifest. */
  role: 'original' | 'captions' | 'document' | 'inbox' | 'other';
  itemId?: string;
  mediaId?: string;
  documentId?: string;
  trashed?: boolean;
  sha256?: string;
}

export interface ArchivePlan {
  /** The snapshot time (ISO): files uploaded after it are not included. */
  at: string;
  /** Short fingerprint of the file list (keys and sizes). */
  fingerprint: string;
  parts: { n: number; files: ArchiveFile[]; bytes: number }[];
  totalBytes: number;
  fileCount: number;
}

// ------------------------------------------------------------------ naming

const EXT_BY_TYPE: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'video/mp4': 'mp4',
  'text/vtt': 'vtt',
  'application/x-subrip': 'srt',
  'text/plain': 'txt',
  'application/pdf': 'pdf',
};

function extFor(contentType: string | undefined): string {
  return EXT_BY_TYPE[(contentType ?? '').split(';')[0]?.trim().toLowerCase() ?? ''] ?? 'bin';
}

/**
 * A file name safe to unpack anywhere: letters, digits, dot, dash,
 * underscore and space only; no leading dots; at most 100 characters
 * (keeping the extension). Never empty.
 */
export function safeFileName(name: string): string {
  let s = '';
  for (const ch of name.normalize('NFC')) s += /[\p{L}\p{N}._ -]/u.test(ch) ? ch : '_';
  let start = 0;
  while (start < s.length && (s[start] === '.' || s[start] === ' ')) start++;
  s = s.slice(start).trim();
  // No trailing dots or spaces (Windows drops them), no reserved device names.
  let end = s.length;
  while (end > 0 && (s[end - 1] === '.' || s[end - 1] === ' ')) end--;
  s = s.slice(0, end);
  const stem = s.split('.')[0] ?? '';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(stem)) s = `_${s}`;
  if (s.length > 100) {
    const dot = s.lastIndexOf('.');
    const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : '';
    s = s.slice(0, 100 - ext.length) + ext;
  }
  return s || 'file';
}

const pad2 = (n: number) => String(n).padStart(2, '0');

// ------------------------------------------------------------------ plan

interface MediaRow {
  id: string;
  item_id: string;
  position: number;
  kind: string;
  original_key: string;
  captions_key: string | null;
  previous_captions_key: string | null;
  content_hash: string | null;
  media_deleted: string | null;
  slug: string;
  item_deleted: string | null;
}

interface DocumentRow {
  id: string;
  item_id: string;
  key: string;
  filename: string;
  doc_deleted: string | null;
  slug: string;
  item_deleted: string | null;
}

async function listBucket(bucket: R2Bucket): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({
      limit: 1000,
      include: ['httpMetadata'],
      ...(cursor ? { cursor } : {}),
    });
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

/** Every file's place in the archive, key and size: if any of it changes, so do the parts. */
async function fingerprintOf(files: readonly ArchiveFile[]): Promise<string> {
  const text = files.map((f) => `${f.path}:${f.key}:${f.size}`).join('\n');
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/** Splits files (in order) into parts of at most `max` bytes; a bigger file gets a part of its own. */
export function splitIntoParts(files: readonly ArchiveFile[], max = PART_MAX_BYTES) {
  const parts: ArchivePlan['parts'] = [];
  let cur: ArchiveFile[] = [];
  let bytes = 0;
  for (const f of files) {
    if (cur.length && bytes + f.size > max) {
      parts.push({ n: parts.length + 1, files: cur, bytes });
      cur = [];
      bytes = 0;
    }
    cur.push(f);
    bytes += f.size;
  }
  if (cur.length || parts.length === 0) parts.push({ n: parts.length + 1, files: cur, bytes });
  return parts;
}

/** What the archive holds at snapshot time `at`, and how it splits into parts. */
export async function planArchive(
  d1: D1Database,
  bucket: R2Bucket,
  at: Date,
  partMax = PART_MAX_BYTES,
): Promise<ArchivePlan> {
  const [objects, mediaRows, docRows, inboxRows] = await Promise.all([
    listBucket(bucket),
    d1
      .prepare(
        `SELECT m.id, m.item_id, m.position, m.kind, m.original_key, m.captions_key,
                m.previous_captions_key, m.content_hash, m.deleted_at AS media_deleted, i.slug, i.deleted_at AS item_deleted
           FROM media m JOIN items i ON i.id = m.item_id`,
      )
      .all<MediaRow>(),
    d1
      .prepare(
        `SELECT d.id, d.item_id, d.key, d.filename, d.deleted_at AS doc_deleted,
                i.slug, i.deleted_at AS item_deleted
           FROM documents d JOIN items i ON i.id = d.item_id`,
      )
      .all<DocumentRow>(),
    d1
      .prepare(
        `SELECT ip.id, json_extract(p.value, '$.key') AS key
           FROM inbox_photos ip, json_each(ip.parts) AS p`,
      )
      .all<{ id: string; key: string | null }>(),
  ]);

  // What each key is, by the database.
  type Known = Omit<ArchiveFile, 'size' | 'uploaded' | 'path'> & { base: string; ext?: string };
  const known = new Map<string, Known>();
  for (const m of mediaRows.results) {
    const trashed = m.item_deleted !== null || m.media_deleted !== null;
    const dir = `${trashed ? 'trash/' : ''}items/${m.slug}`;
    const label = `${pad2(m.position + 1)}-${m.kind === 'video' ? 'video' : 'photo'}`;
    known.set(m.original_key, {
      key: m.original_key,
      role: 'original',
      itemId: m.item_id,
      mediaId: m.id,
      trashed,
      ...(m.content_hash ? { sha256: m.content_hash } : {}),
      base: `${dir}/${label}`,
    });
    if (m.captions_key) {
      known.set(m.captions_key, {
        key: m.captions_key,
        role: 'captions',
        itemId: m.item_id,
        mediaId: m.id,
        trashed,
        base: `${dir}/${label}-captions`,
      });
    }
    if (m.previous_captions_key) {
      known.set(m.previous_captions_key, {
        key: m.previous_captions_key,
        role: 'captions',
        itemId: m.item_id,
        mediaId: m.id,
        trashed,
        base: `${dir}/${label}-captions-previous`,
      });
    }
  }
  for (const d of docRows.results) {
    const trashed = d.item_deleted !== null || d.doc_deleted !== null;
    const name = safeFileName(d.filename);
    const dot = name.lastIndexOf('.');
    known.set(d.key, {
      key: d.key,
      role: 'document',
      itemId: d.item_id,
      documentId: d.id,
      trashed,
      base: `${trashed ? 'trash/' : ''}items/${d.slug}/documents/${dot > 0 ? name.slice(0, dot) : name}`,
      ...(dot > 0 && dot < name.length - 1 ? { ext: name.slice(dot + 1) } : {}),
    });
  }
  for (const p of inboxRows.results) {
    if (p.key && !known.has(p.key)) {
      known.set(p.key, {
        key: p.key,
        role: 'inbox',
        base: `inbox/${p.id}-${safeFileName(p.key.replace(/\//g, '_'))}`,
      });
    }
  }

  const used = new Set<string>();
  const files: ArchiveFile[] = objects
    .filter((o) => o.uploaded.getTime() <= at.getTime())
    .map((o) => {
      const k = known.get(o.key) ?? {
        key: o.key,
        role: 'other' as const,
        base: `other/${safeFileName(o.key.replace(/\//g, '_'))}`,
      };
      const { base, ext: knownExt, ...rest } = k as Known;
      const ext = knownExt ?? extFor(o.httpMetadata?.contentType);
      // Compared ignoring case: Windows and macOS would unpack "A.pdf" and
      // "a.pdf" onto the same file, and one would overwrite the other.
      let path = `${base}.${ext}`;
      for (let i = 2; used.has(path.toLowerCase()); i++) path = `${base}-${i}.${ext}`;
      used.add(path.toLowerCase());
      return { ...rest, path, size: o.size, uploaded: o.uploaded };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const parts = splitIntoParts(files, partMax);
  return {
    at: at.toISOString(),
    fingerprint: await fingerprintOf(files),
    parts,
    totalBytes: files.reduce((s, f) => s + f.size, 0),
    fileCount: files.length,
  };
}

// ------------------------------------------------------------------ stream

function readme(plan: ArchivePlan, siteName: string): string {
  return [
    `${siteName}: full archive`,
    '',
    `Made ${new Date().toISOString()} from the collection as it was at ${plan.at}.`,
    `${plan.fileCount} files in ${plan.parts.length} part${plan.parts.length === 1 ? '' : 's'}; this is part 1.`,
    '',
    'database.json  every table of the database (the same export the nightly backup makes).',
    'manifest.json  every file in every part: where it came from and what it belongs to.',
    'items/<url name>/            photo and video masters (no metadata), caption files, documents.',
    'trash/items/<url name>/      the same for items or files in the trash.',
    'inbox/                       photos waiting in the photo inbox.',
    'other/                       files the database does not mention (kept so nothing is lost).',
    '',
    'Photos and videos are the private masters, as stored after upload. The',
    'public sizes are made from them and are not included.',
    '',
  ].join('\r\n');
}

function manifest(plan: ArchivePlan): string {
  return JSON.stringify(
    {
      format: 'collection-gallery-archive',
      version: 1,
      at: plan.at,
      fingerprint: plan.fingerprint,
      parts: plan.parts.length,
      files: plan.parts.flatMap((p) =>
        p.files.map((f) => ({
          part: p.n,
          path: f.path,
          size: f.size,
          role: f.role,
          key: f.key,
          ...(f.itemId ? { itemId: f.itemId } : {}),
          ...(f.mediaId ? { mediaId: f.mediaId } : {}),
          ...(f.documentId ? { documentId: f.documentId } : {}),
          ...(f.trashed ? { trashed: true } : {}),
          ...(f.sha256 ? { sha256: f.sha256 } : {}),
        })),
      ),
    },
    null,
    2,
  );
}

/**
 * The zip for part `n` of `plan`, as a stream that is written as it is read
 * (backpressure: nothing more is fetched until the reader has taken what
 * came before). A failure aborts the stream, so a download never ends with a
 * silently broken zip.
 */
export function archivePartStream(
  d1: D1Database,
  bucket: R2Bucket,
  plan: ArchivePlan,
  n: number,
  /** `database`: part 1's database.json, if already built (so a failure can be answered plainly). */
  opts: { siteName: string; now?: Date; database?: string },
): ReadableStream<Uint8Array> {
  const part = plan.parts.find((p) => p.n === n);
  if (!part) throw new DomainError('not_found', { part: n });
  const now = opts.now ?? new Date();
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let pending: Uint8Array[] = [];
  let failed: unknown = null;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else if (chunk.length) pending.push(chunk);
  });
  const flush = async () => {
    if (failed) throw failed instanceof Error ? failed : new Error('zip error');
    const out = pending;
    pending = [];
    for (const c of out) await writer.write(c);
  };
  const addText = async (path: string, text: string) => {
    const entry = new ZipPassThrough(path);
    entry.mtime = now;
    zip.add(entry);
    entry.push(new TextEncoder().encode(text), true);
    await flush();
  };

  void (async () => {
    try {
      if (n === 1) {
        await addText('README.txt', readme(plan, opts.siteName));
        await addText('manifest.json', manifest(plan));
        await addText(
          'database.json',
          opts.database ?? JSON.stringify(await exportDatabase(d1, now)),
        );
      }
      const missing: string[] = [];
      for (const f of part.files) {
        const obj = await bucket.get(f.key);
        if (!obj) {
          missing.push(f.path);
          continue;
        }
        const entry = new ZipPassThrough(f.path);
        entry.mtime = f.uploaded;
        zip.add(entry);
        const reader = obj.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          entry.push(value, false);
          await flush();
        }
        entry.push(new Uint8Array(0), true);
        await flush();
      }
      if (missing.length) {
        await addText(
          `MISSING-part-${n}.txt`,
          `These files were deleted after the archive was planned:\r\n${missing.join('\r\n')}\r\n`,
        );
      }
      zip.end();
      await flush();
      await writer.close();
    } catch (err) {
      await writer.abort(err).catch(() => undefined);
    }
  })();
  return readable;
}

// ------------------------------------------------------------------ audit

/** Notes a part download in the audit log (who, when, which snapshot). */
export async function recordArchiveDownload(
  d1: D1Database,
  plan: ArchivePlan,
  n: number,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  await run(db, [
    audit(
      db,
      'archive',
      actor,
      'archive.download',
      plan.fingerprint,
      { part: n, parts: plan.parts.length, at: plan.at },
      now.toISOString(),
    ),
  ]);
}
