/**
 * "Needs fixing" marks (Train 1, admin browsing): while browsing or
 * scrolling, the owner marks an item to come back to, with a short note
 * ("photo is blurry", "check the date"), then finds the marked items with the
 * item list's "Needs fixing" filter and fixes them in a batch.
 *
 * Stored in their own admin-only table (`item_fix_marks`), never on `items`,
 * so no public query can pick a note up (INV-1). A mark is a to-do, not
 * content: no revision history, and it is removed when ticked off. Each
 * change is in the audit log (SEC-13), without the note's text.
 *
 * Only the admin Worker may import this module.
 */
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import { FIX_NOTE_MAX, itemFixMarks, items } from '../db/schema.ts';
import { audit, run, slices } from './db-util.ts';
import { DomainError } from './domain-error.ts';

export { FIX_NOTE_MAX } from '../db/schema.ts';

export interface FixMark {
  note: string;
  markedAt: string;
}

/** The note: plain text, line breaks kept, trimmed; empty is fine (just "needs fixing"). */
export const FixNote = z
  .string()
  .max(FIX_NOTE_MAX * 2)
  .transform((s) => s.normalize('NFC').replace(/\r\n?/g, '\n').trim())
  .pipe(z.string().max(FIX_NOTE_MAX, `At most ${FIX_NOTE_MAX} characters.`));

export const FixMarkInput = z.strictObject({ note: FixNote });

async function itemExists(d1: D1Database, itemId: string): Promise<void> {
  const [row] = await drizzle(d1)
    .select({ id: items.id })
    .from(items)
    .where(eq(items.id, itemId))
    .limit(1);
  if (!row) throw new DomainError('not_found');
}

/** An item's mark, or null. */
export async function getFixMark(d1: D1Database, itemId: string): Promise<FixMark | null> {
  const [row] = await drizzle(d1)
    .select({ note: itemFixMarks.note, markedAt: itemFixMarks.markedAt })
    .from(itemFixMarks)
    .where(eq(itemFixMarks.itemId, itemId))
    .limit(1);
  return row ?? null;
}

/**
 * Marks an item as needing a fix, or changes the note of its mark. The
 * first marking's time is kept when only the note changes.
 */
export async function setFixMark(
  d1: D1Database,
  itemId: string,
  note: string,
  actor: string,
  now: Date = new Date(),
): Promise<FixMark> {
  const text = FixNote.parse(note);
  await itemExists(d1, itemId);
  const db = drizzle(d1);
  const at = now.toISOString();
  const before = await getFixMark(d1, itemId);
  await run(db, [
    db
      .insert(itemFixMarks)
      .values({ itemId, note: text, markedAt: at })
      .onConflictDoUpdate({ target: itemFixMarks.itemId, set: { note: text } }),
    audit(db, 'item', actor, before ? 'item.fix_note' : 'item.fix_mark', itemId, {}, at),
  ]);
  return { note: text, markedAt: before?.markedAt ?? at };
}

/** Ticks a mark off ("Fixed"). Clearing an item without a mark does nothing. */
export async function clearFixMark(
  d1: D1Database,
  itemId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  await itemExists(d1, itemId);
  if (!(await getFixMark(d1, itemId))) return;
  const db = drizzle(d1);
  await run(db, [
    db.delete(itemFixMarks).where(eq(itemFixMarks.itemId, itemId)),
    audit(db, 'item', actor, 'item.fix_clear', itemId, {}, now.toISOString()),
  ]);
}

/** The marks of the listed items (sliced for D1's parameter limit). */
export async function fixMarksFor(
  d1: D1Database,
  itemIds: readonly string[],
): Promise<Map<string, FixMark>> {
  const db = drizzle(d1);
  const out = new Map<string, FixMark>();
  for (const part of slices(itemIds)) {
    const rows = await db
      .select({ itemId: itemFixMarks.itemId, note: itemFixMarks.note, at: itemFixMarks.markedAt })
      .from(itemFixMarks)
      .where(inArray(itemFixMarks.itemId, part));
    for (const r of rows) out.set(r.itemId, { note: r.note, markedAt: r.at });
  }
  return out;
}
