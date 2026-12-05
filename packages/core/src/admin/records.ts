/**
 * Collector records (ADM-13, §4.5; M6 step 5): valuations, the provenance
 * timeline and documents, all admin-only (INV-1: nothing here is ever read
 * by the public Worker).
 *
 * - Every change is one D1 batch with an audit entry, bumps the item's
 *   `updated_at` and writes a revision snapshot that includes the item's
 *   valuations and provenance, so a deleted entry stays in the history and
 *   comes back with "Restore" (INV-2).
 * - The latest valuation (by date) is the item's current estimate (§4.5).
 * - Prices are US dollars (D-57).
 * - Documents are stored in the private bucket under a random key, pictures
 *   stripped of metadata first (media/document.ts), always downloaded as an
 *   attachment (ABU-04). Removing one moves it to the trash for 30 days, like
 *   a photo; the daily job then deletes it for good.
 *
 * Only the admin Worker may import this module.
 */
import { and, asc, desc, eq, isNotNull, lt } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { PROVENANCE_TYPES, documents, provenanceEvents, valuations } from '../db/schema.ts';
import { logEvent } from '../errors.ts';
import { randomKey, ulid } from '../ids.ts';
import { DocumentError, prepareDocument } from '../media/document.ts';
import { safeFileName } from './archive.ts';
import { MAX_IN_LIST, audit, run, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { itemRecordsChange, type ProvenanceSnapshot, type ValuationSnapshot } from './items.ts';
import { hasInvisible } from './validation.ts';

export { DOCUMENT_MAX_BYTES } from '../media/document.ts';
export { PROVENANCE_TYPES } from '../db/schema.ts';

export const RECORD_SOURCE_MAX = 200;
export const RECORD_NOTE_MAX = 5_000;
export const DOCUMENT_NAME_MAX = 120;
export const DOCUMENT_RETENTION_DAYS = 30;
export const DOCUMENT_PURGE_ACTOR = 'system:trash-purge';

export const PROVENANCE_LABEL: Record<(typeof PROVENANCE_TYPES)[number], string> = {
  acquired: 'Acquired',
  gifted: 'Gifted',
  appraised: 'Appraised',
  restored: 'Restored',
  exhibited: 'Exhibited',
  other: 'Other',
};

// ------------------------------------------------------------------ input

/** One line of optional text: normalized, trimmed, no invisible characters. */
const line = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize('NFC').replace(/\s+/g, ' ').trim())
    .pipe(
      z
        .string()
        .max(max)
        .refine((s) => !hasInvisible(s), 'Contains an invisible character.'),
    );

const text = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
    .pipe(z.string().max(max));

const isRealDate = (s: string) => {
  const [y, m = 1, d = 1] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y ?? 0, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
};

/** A provenance date: "1987", "1987-05" or "1987-05-31" (old records are often vague). */
export const ProvenanceDate = z
  .string()
  .trim()
  .regex(/^\d{4}(-\d{2}(-\d{2})?)?$/, 'Use YYYY, YYYY-MM or YYYY-MM-DD.')
  .refine(isRealDate, 'Not a real date.');

const money = z.number().int().min(0).max(1_000_000_000_000);

const valuationFields = {
  date: z.iso.date(),
  valueCents: money,
  source: line(RECORD_SOURCE_MAX),
  note: text(RECORD_NOTE_MAX),
};
export const ValuationInput = z.strictObject({
  ...valuationFields,
  source: valuationFields.source.default(''),
  note: valuationFields.note.default(''),
});
export type ValuationInput = z.input<typeof ValuationInput>;
/** Only the fields given change (no defaults, so an edit never blanks another field). */
export const ValuationUpdate = z.strictObject(valuationFields).partial();

const provenanceFields = {
  date: ProvenanceDate,
  type: z.enum(PROVENANCE_TYPES),
  counterparty: line(RECORD_SOURCE_MAX),
  description: text(RECORD_NOTE_MAX),
};
export const ProvenanceInput = z.strictObject({
  ...provenanceFields,
  counterparty: provenanceFields.counterparty.default(''),
  description: provenanceFields.description.default(''),
});
export type ProvenanceInput = z.input<typeof ProvenanceInput>;
export const ProvenanceUpdate = z.strictObject(provenanceFields).partial();

/** The keys that were given (zod's partial() leaves absent keys out, but be sure). */
/** The fields an edit gives; an edit that gives none is refused (400, not a database error). */
function given<T extends object>(o: T): { [K in keyof T]-?: Exclude<T[K], undefined> } {
  const entries = Object.entries(o).filter(([, v]) => v !== undefined);
  if (entries.length === 0) throw new DomainError('invalid', { reason: 'nothing_to_change' });
  return Object.fromEntries(entries) as {
    [K in keyof T]-?: Exclude<T[K], undefined>;
  };
}

// ------------------------------------------------------------------ reading

export type DocumentRow = typeof documents.$inferSelect;

export interface ItemRecords {
  /** Newest first. */
  valuations: ValuationSnapshot[];
  /** The current estimate: the latest valuation, or null. */
  estimate: ValuationSnapshot | null;
  /** Oldest first (a timeline). */
  provenance: ProvenanceSnapshot[];
  documents: DocumentRow[];
  trashedDocuments: DocumentRow[];
}

/** By date, then by when it was entered (so two on one day keep their order). */
const later = (a: ValuationSnapshot, b: ValuationSnapshot) =>
  b.date.localeCompare(a.date) ||
  b.createdAt.localeCompare(a.createdAt) ||
  b.id.localeCompare(a.id);

export async function listRecords(d1: D1Database, itemId: string): Promise<ItemRecords> {
  const db = drizzle(d1);
  const [vals, prov, docs] = await db.batch([
    db.select().from(valuations).where(eq(valuations.itemId, itemId)),
    db
      .select()
      .from(provenanceEvents)
      .where(eq(provenanceEvents.itemId, itemId))
      .orderBy(asc(provenanceEvents.date), asc(provenanceEvents.createdAt)),
    db
      .select()
      .from(documents)
      .where(eq(documents.itemId, itemId))
      .orderBy(desc(documents.createdAt)),
  ]);
  const sorted = vals.map(({ itemId: _ignored, ...v }) => v).sort(later);
  return {
    valuations: sorted,
    estimate: sorted[0] ?? null,
    provenance: prov.map(({ itemId: _ignored, ...p }) => p),
    documents: docs.filter((d) => d.deletedAt === null),
    trashedDocuments: docs.filter((d) => d.deletedAt !== null),
  };
}

// ------------------------------------------------------------------ valuations

async function valuationRow(db: Db, id: string) {
  const [row] = await db.select().from(valuations).where(eq(valuations.id, id)).limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

export async function addValuation(
  d1: D1Database,
  itemId: string,
  input: ValuationInput,
  actor: string,
  now: Date = new Date(),
): Promise<ValuationSnapshot> {
  const v = ValuationInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const change = await itemRecordsChange(db, itemId, at);
  const row: ValuationSnapshot = { id: ulid(now.getTime()), currency: 'USD', createdAt: at, ...v };
  await run(db, [
    db.insert(valuations).values({ ...row, itemId }),
    ...change.ops({ valuations: [...change.valuations, row] }),
    audit(db, 'item', actor, 'valuation.add', itemId, { valuationId: row.id, date: v.date }, at),
  ]);
  return row;
}

export async function updateValuation(
  d1: D1Database,
  valuationId: string,
  input: z.input<typeof ValuationUpdate>,
  actor: string,
  now: Date = new Date(),
): Promise<ValuationSnapshot> {
  const patch = given(ValuationUpdate.parse(input));
  const db = drizzle(d1);
  const at = now.toISOString();
  const { itemId, ...current } = await valuationRow(db, valuationId);
  const change = await itemRecordsChange(db, itemId, at);
  const next: ValuationSnapshot = { ...current, ...patch };
  await run(db, [
    db.update(valuations).set(patch).where(eq(valuations.id, valuationId)),
    ...change.ops({
      valuations: change.valuations.map((v) => (v.id === valuationId ? next : v)),
    }),
    audit(db, 'item', actor, 'valuation.update', itemId, { valuationId }, at),
  ]);
  return next;
}

/** Deletes a valuation. It stays in the item's revision history, from which it can be restored. */
export async function removeValuation(
  d1: D1Database,
  valuationId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const { itemId } = await valuationRow(db, valuationId);
  const change = await itemRecordsChange(db, itemId, at);
  await run(db, [
    db.delete(valuations).where(eq(valuations.id, valuationId)),
    ...change.ops({ valuations: change.valuations.filter((v) => v.id !== valuationId) }),
    audit(db, 'item', actor, 'valuation.remove', itemId, { valuationId }, at),
  ]);
}

// ------------------------------------------------------------------ provenance

async function provenanceRow(db: Db, id: string) {
  const [row] = await db
    .select()
    .from(provenanceEvents)
    .where(eq(provenanceEvents.id, id))
    .limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

export async function addProvenance(
  d1: D1Database,
  itemId: string,
  input: ProvenanceInput,
  actor: string,
  now: Date = new Date(),
): Promise<ProvenanceSnapshot> {
  const p = ProvenanceInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const change = await itemRecordsChange(db, itemId, at);
  const row: ProvenanceSnapshot = { id: ulid(now.getTime()), createdAt: at, ...p };
  await run(db, [
    db.insert(provenanceEvents).values({ ...row, itemId }),
    ...change.ops({ provenance: [...change.provenance, row] }),
    audit(db, 'item', actor, 'provenance.add', itemId, { provenanceId: row.id, type: p.type }, at),
  ]);
  return row;
}

export async function updateProvenance(
  d1: D1Database,
  provenanceId: string,
  input: z.input<typeof ProvenanceUpdate>,
  actor: string,
  now: Date = new Date(),
): Promise<ProvenanceSnapshot> {
  const patch = given(ProvenanceUpdate.parse(input));
  const db = drizzle(d1);
  const at = now.toISOString();
  const { itemId, ...current } = await provenanceRow(db, provenanceId);
  const change = await itemRecordsChange(db, itemId, at);
  const next: ProvenanceSnapshot = { ...current, ...patch };
  await run(db, [
    db.update(provenanceEvents).set(patch).where(eq(provenanceEvents.id, provenanceId)),
    ...change.ops({
      provenance: change.provenance.map((p) => (p.id === provenanceId ? next : p)),
    }),
    audit(db, 'item', actor, 'provenance.update', itemId, { provenanceId }, at),
  ]);
  return next;
}

/**
 * Deletes a provenance event. It stays in the revision history; documents
 * attached to it stay with the item (no longer linked to an event).
 */
export async function removeProvenance(
  d1: D1Database,
  provenanceId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const { itemId } = await provenanceRow(db, provenanceId);
  const change = await itemRecordsChange(db, itemId, at);
  await run(db, [
    db
      .update(documents)
      .set({ provenanceEventId: null })
      .where(eq(documents.provenanceEventId, provenanceId)),
    db.delete(provenanceEvents).where(eq(provenanceEvents.id, provenanceId)),
    ...change.ops({ provenance: change.provenance.filter((p) => p.id !== provenanceId) }),
    audit(db, 'item', actor, 'provenance.remove', itemId, { provenanceId }, at),
  ]);
}

// ------------------------------------------------------------------ documents

export interface DocumentBuckets {
  MEDIA_PRIVATE: R2Bucket;
}

/**
 * The name a document is saved under: the owner's file name made safe for
 * every system, with the extension of what the file really is.
 */
export function documentFileName(name: string, ext: string): string {
  const safe = safeFileName(name.split(/[\\/]/).pop() ?? '');
  const dot = safe.lastIndexOf('.');
  let stem = (dot > 0 ? safe.slice(0, dot) : safe).trim();
  if (stem.length > DOCUMENT_NAME_MAX - ext.length - 1) {
    stem = stem.slice(0, DOCUMENT_NAME_MAX - ext.length - 1).trim();
  }
  return `${stem || 'document'}.${ext}`;
}

async function checkEvent(db: Db, itemId: string, eventId: string | null): Promise<void> {
  if (eventId === null) return;
  const row = await provenanceRow(db, eventId).catch(() => null);
  if (!row || row.itemId !== itemId) {
    throw new DomainError('invalid', { reason: 'unknown_provenance_event' });
  }
}

const DocumentMeta = z.strictObject({
  filename: z.string().max(1000),
  provenanceEventId: z.string().max(32).nullable().default(null),
});

/**
 * Stores an uploaded document for an item: checks what it is from its bytes,
 * strips pictures of metadata, writes it to the private bucket, then records
 * it. A failed database write deletes the file again.
 */
export async function addDocument(
  d1: D1Database,
  buckets: DocumentBuckets,
  itemId: string,
  meta: z.input<typeof DocumentMeta>,
  bytes: Uint8Array,
  actor: string,
  now: Date = new Date(),
): Promise<DocumentRow> {
  const m = DocumentMeta.parse(meta);
  const db = drizzle(d1);
  const at = now.toISOString();
  // Refuses unknown and trashed items before anything is stored. Documents
  // aren't part of revisions (they have their own trash), so its ops aren't used.
  await itemRecordsChange(db, itemId, at);
  await checkEvent(db, itemId, m.provenanceEventId);
  let prepared;
  try {
    prepared = prepareDocument(bytes);
  } catch (err) {
    if (err instanceof DocumentError) throw new DomainError('invalid', { reason: err.reason });
    throw err;
  }
  const row: DocumentRow = {
    id: ulid(now.getTime()),
    itemId,
    provenanceEventId: m.provenanceEventId,
    key: randomKey(),
    filename: documentFileName(m.filename, prepared.ext),
    mime: prepared.mime,
    size: prepared.bytes.length,
    createdAt: at,
    deletedAt: null,
  };
  await buckets.MEDIA_PRIVATE.put(row.key, prepared.bytes, {
    httpMetadata: { contentType: prepared.mime },
  });
  try {
    await run(db, [
      db.insert(documents).values(row),
      audit(
        db,
        'item',
        actor,
        'document.add',
        itemId,
        { documentId: row.id, filename: row.filename, size: row.size },
        at,
      ),
    ]);
  } catch (err) {
    await buckets.MEDIA_PRIVATE.delete(row.key).catch(() => undefined);
    throw err;
  }
  return row;
}

async function documentRow(db: Db, id: string): Promise<DocumentRow> {
  const [row] = await db.select().from(documents).where(eq(documents.id, id)).limit(1);
  if (!row) throw new DomainError('not_found');
  return row;
}

const DocumentUpdate = z.strictObject({
  filename: z.string().max(1000).optional(),
  provenanceEventId: z.string().max(32).nullable().optional(),
});

/** Rename a document or attach it to one of its item's provenance events (or none). */
export async function updateDocument(
  d1: D1Database,
  documentId: string,
  input: z.input<typeof DocumentUpdate>,
  actor: string,
  now: Date = new Date(),
): Promise<DocumentRow> {
  const patch = DocumentUpdate.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await documentRow(db, documentId);
  if (row.deletedAt !== null) throw new DomainError('conflict', { reasons: ['in_trash'] });
  if (patch.provenanceEventId !== undefined) {
    await checkEvent(db, row.itemId, patch.provenanceEventId);
  }
  const ext = row.filename.split('.').pop() ?? 'bin';
  const next: DocumentRow = {
    ...row,
    ...(patch.filename !== undefined ? { filename: documentFileName(patch.filename, ext) } : {}),
    ...(patch.provenanceEventId !== undefined
      ? { provenanceEventId: patch.provenanceEventId }
      : {}),
  };
  await run(db, [
    db
      .update(documents)
      .set({ filename: next.filename, provenanceEventId: next.provenanceEventId })
      .where(eq(documents.id, documentId)),
    audit(db, 'item', actor, 'document.update', row.itemId, { documentId }, at),
  ]);
  return next;
}

/** Move a document to the trash (restorable for 30 days). */
export async function removeDocument(
  d1: D1Database,
  documentId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await documentRow(db, documentId);
  if (row.deletedAt !== null) return;
  await run(db, [
    db.update(documents).set({ deletedAt: at }).where(eq(documents.id, documentId)),
    audit(db, 'item', actor, 'document.remove', row.itemId, { documentId }, at),
  ]);
}

export async function restoreDocument(
  d1: D1Database,
  documentId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const at = now.toISOString();
  const row = await documentRow(db, documentId);
  if (row.deletedAt === null) return;
  await run(db, [
    db.update(documents).set({ deletedAt: null }).where(eq(documents.id, documentId)),
    audit(db, 'item', actor, 'document.restore', row.itemId, { documentId }, at),
  ]);
}

/** A document's row and stored file, for download (trashed ones too, so they can be checked before restoring). */
export async function getDocumentObject(
  d1: D1Database,
  buckets: DocumentBuckets,
  documentId: string,
): Promise<{ row: DocumentRow; object: R2ObjectBody } | null> {
  const db = drizzle(d1);
  const [row] = await db.select().from(documents).where(eq(documents.id, documentId)).limit(1);
  if (!row) return null;
  const object = await buckets.MEDIA_PRIVATE.get(row.key);
  return object ? { row, object } : null;
}

/** Daily job: permanently delete documents in the trash for more than 30 days (database, then storage). */
export async function purgeRemovedDocuments(
  d1: D1Database,
  buckets: DocumentBuckets,
  now: Date = new Date(),
): Promise<number> {
  const db = drizzle(d1);
  const cutoff = new Date(now.getTime() - DOCUMENT_RETENTION_DAYS * 86_400_000).toISOString();
  const rows = await db
    .select({ id: documents.id, itemId: documents.itemId, key: documents.key })
    .from(documents)
    .where(and(isNotNull(documents.deletedAt), lt(documents.deletedAt, cutoff)))
    .limit(MAX_IN_LIST);
  if (rows.length === 0) return 0;
  const at = now.toISOString();
  const ops: Op[] = rows.flatMap((r) => [
    db.delete(documents).where(eq(documents.id, r.id)),
    audit(db, 'item', DOCUMENT_PURGE_ACTOR, 'document.purge', r.itemId, { documentId: r.id }, at),
  ]);
  await run(db, ops);
  try {
    await buckets.MEDIA_PRIVATE.delete(rows.map((r) => r.key));
  } catch {
    logEvent('error', 'document_storage_delete_failed', { count: rows.length });
  }
  logEvent('info', 'removed_documents_purged', { documents: rows.length });
  return rows.length;
}
