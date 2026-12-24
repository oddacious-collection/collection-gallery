/**
 * The posting queue (Train 19, D-222): the owner approves finished drafts, and
 * the admin Worker's hourly job posts them by itself, a set number a day.
 *
 * What must hold, and where:
 * - **A queued item is a draft** (INV-1). The queue has its own admin-only
 *   tables; nothing about the item changes until it is posted.
 * - **Only what the owner approved is posted.** Two database triggers
 *   (migration 0030, described at `postQueue` in db/schema.ts) take an item
 *   out when it stops being a draft, or when anyone but the approver changes
 *   it. They hold for every code path, those written later included.
 * - **Never more than the set number a day.** Each post takes a numbered place
 *   in its day (`post_queue_posts`, primary key day + place) in the same
 *   transaction that publishes the item. Two runs at once want the same place,
 *   and the database lets one have it; the other's whole transaction is undone.
 *   Only today is ever looked at, so missed days are not caught up.
 * - **Publishing has one path:** `setItemStatus`, with its rules, revision,
 *   audit entry and search index. This module only adds the place to its batch.
 *
 * Only the admin Worker may import this module.
 */
import { and, asc, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { z } from 'zod';
import {
  QUEUE_MAX_PER_DAY,
  type QUEUE_SKIP_REASONS,
  items,
  postQueue,
  postQueuePosts,
  postQueueState,
} from '../db/schema.ts';
import { logEvent } from '../errors.ts';
import { ULID_PATTERN } from '../ids.ts';
import { audit, run, slices, type Db, type Op } from './db-util.ts';
import { DomainError } from './domain-error.ts';
import { publishBlockersFor, setItemStatus } from './items.ts';
import { expectedPosts, isTimeZone, localTime, type PostSchedule } from './post-schedule.ts';

export { QUEUE_MAX_PER_DAY } from '../db/schema.ts';
export { QUEUE_RUN_MINUTE, localTime, type PostSchedule } from './post-schedule.ts';

/** Who the audit log names for what the job does by itself (SEC-13). */
export const QUEUE_ACTOR = 'system:posting-queue';

/** The dashboard says the queue is running low from this many days on. */
export const QUEUE_LOW_DAYS = 3;

export type QueueSkipReason = (typeof QUEUE_SKIP_REASONS)[number];

// ------------------------------------------------------------------ the schedule

export interface PostQueueState extends PostSchedule {
  paused: boolean;
}

export const QueueScheduleInput = z.strictObject({
  perDay: z.coerce.number().int().min(1).max(QUEUE_MAX_PER_DAY),
  hour: z.coerce.number().int().min(0).max(23),
  timezone: z.string().refine(isTimeZone, 'choose a timezone from the list'),
});

/** The saved schedule, or null before the owner has saved one (nothing is posted until then). */
export async function queueState(d1: D1Database): Promise<PostQueueState | null> {
  const [row] = await drizzle(d1).select().from(postQueueState).limit(1);
  if (!row) return null;
  return { paused: row.paused, perDay: row.perDay, hour: row.hour, timezone: row.timezone };
}

/** Saves the schedule. The first save starts the queue; later ones leave a pause as it is. */
export async function saveQueueSchedule(
  d1: D1Database,
  input: z.input<typeof QueueScheduleInput>,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const data = QueueScheduleInput.parse(input);
  const db = drizzle(d1);
  const at = now.toISOString();
  await run(db, [
    db
      .insert(postQueueState)
      .values({ id: 1, ...data, updatedAt: at })
      .onConflictDoUpdate({ target: postQueueState.id, set: { ...data, updatedAt: at } }),
    audit(db, 'settings', actor, 'queue.schedule', 'queue', data, at),
  ]);
}

export async function setQueuePaused(
  d1: D1Database,
  paused: boolean,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const state = await queueState(d1);
  if (!state) throw new DomainError('conflict', { reasons: ['queue_no_schedule'] });
  if (state.paused === paused) return;
  const db = drizzle(d1);
  const at = now.toISOString();
  await run(db, [
    db.update(postQueueState).set({ paused, updatedAt: at }).where(eq(postQueueState.id, 1)),
    audit(db, 'settings', actor, paused ? 'queue.pause' : 'queue.resume', 'queue', {}, at),
  ]);
}

// ------------------------------------------------------------------ approving

/** What an item must be to be posted, checked by the database at the moment it counts (§4.1). */
const POSTABLE = sql.raw(`i.status = 'draft' AND i.kind = 'owned' AND i.deleted_at IS NULL
  AND EXISTS (SELECT 1 FROM item_categories c WHERE c.item_id = i.id)
  AND EXISTS (SELECT 1 FROM media m WHERE m.item_id = i.id AND m.deleted_at IS NULL)`);

export interface QueueResult {
  id: string;
  ok: boolean;
  /** Why it wasn't added: the publish rules, or it isn't a draft. */
  reasons?: string[];
}

/**
 * "Approve, add to queue": each draft that could be published right now joins
 * the end of the queue, in the order given; the others say why not. Approving
 * one that is already waiting keeps its place; one that was skipped joins the
 * end again. The item itself isn't touched.
 */
export async function approveForQueue(
  d1: D1Database,
  itemIds: string[],
  actor: string,
  now: Date = new Date(),
): Promise<QueueResult[]> {
  const ids = [...new Set(itemIds)];
  const db = drizzle(d1);
  const at = now.toISOString();
  const found = await publishBlockersFor(d1, ids);
  const results = ids.map((id): QueueResult => {
    const item = found.get(id);
    if (!item) return { id, ok: false, reasons: ['not_found'] };
    const reasons = [...item.reasons];
    if (item.status === 'public') reasons.push('already_public');
    if (item.status === 'private') reasons.push('not_a_draft');
    return reasons.length > 0 ? { id, ok: false, reasons } : { id, ok: true };
  });
  await run(
    db,
    results
      .filter((r) => r.ok)
      .flatMap((r) => [
        // Read again inside the transaction: an item trashed a moment ago isn't added.
        db
          .insert(postQueue)
          .select(
            sql`SELECT i.id, (SELECT coalesce(max(position), 0) + 1 FROM post_queue),
                  ${actor}, ${at}, NULL, NULL, NULL
                FROM items i WHERE i.id = ${r.id} AND ${POSTABLE}`,
          )
          .onConflictDoUpdate({
            target: postQueue.itemId,
            set: {
              position: sql`CASE WHEN skipped_at IS NULL THEN position ELSE excluded.position END`,
              approvedBy: actor,
              approvedAt: at,
              skippedAt: null,
              skipReason: null,
              skippedBy: null,
            },
          }),
        audit(db, 'item', actor, 'queue.add', r.id, {}, at),
      ]),
  );
  return results;
}

/** One draft (the editor's button): refused with the reasons, as publishing is. */
export async function approveOne(
  d1: D1Database,
  itemId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const [result] = await approveForQueue(d1, [itemId], actor, now);
  if (!result?.ok) {
    if (result?.reasons?.includes('not_found')) throw new DomainError('not_found');
    throw new DomainError('cannot_publish', { reasons: result?.reasons ?? [] });
  }
}

/** Takes an item out of the queue; it stays a draft. */
export async function removeFromQueue(
  d1: D1Database,
  itemId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const [row] = await db
    .select({ id: postQueue.itemId })
    .from(postQueue)
    .where(eq(postQueue.itemId, itemId));
  if (!row) throw new DomainError('conflict', { reasons: ['not_in_queue'] });
  await run(db, [
    db.delete(postQueue).where(eq(postQueue.itemId, itemId)),
    audit(db, 'item', actor, 'queue.remove', itemId, {}, now.toISOString()),
  ]);
}

// ------------------------------------------------------------------ the order

const LINE = [asc(postQueue.position), asc(postQueue.itemId)] as const;

export const QueueMove = z.strictObject({
  itemId: z.string().regex(ULID_PATTERN),
  /** The place it goes to, from 1; past the end means last. */
  to: z.number().int().min(1),
});

/** Moves a waiting item to a place in the line. Returns the new order. */
export async function moveInQueue(
  d1: D1Database,
  input: z.input<typeof QueueMove>,
  actor: string,
  now: Date = new Date(),
): Promise<string[]> {
  const { itemId, to } = QueueMove.parse(input);
  const db = drizzle(d1);
  const order = (
    await db
      .select({ id: postQueue.itemId })
      .from(postQueue)
      .where(isNull(postQueue.skippedAt))
      .orderBy(...LINE)
  ).map((r) => r.id);
  const from = order.indexOf(itemId);
  if (from < 0) throw new DomainError('conflict', { reasons: ['not_in_queue'] });
  order.splice(from, 1);
  order.splice(to - 1, 0, itemId);
  const place = order.indexOf(itemId) + 1;
  if (place - 1 === from) return order;
  await run(db, [
    // One statement for the whole line, however long it is.
    db
      .update(postQueue)
      .set({
        position: sql`coalesce((SELECT o.key + 1 FROM json_each(${JSON.stringify(order)}) o
          WHERE o.value = post_queue.item_id), position)`,
      })
      .where(isNull(postQueue.skippedAt)),
    audit(
      db,
      'item',
      actor,
      'queue.move',
      itemId,
      { from: from + 1, to: place },
      now.toISOString(),
    ),
  ]);
  return order;
}

// ------------------------------------------------------------------ posting

const RECENT_MS = 50 * 3_600_000;

/**
 * How many were already posted on today's date there, "Post now" included, and
 * the day's next free place. A post counts by its own time, so changing the
 * timezone can't make room for more on the same day.
 */
async function postsToday(
  db: Db,
  timezone: string,
  now: Date,
): Promise<{ day: string; count: number; nextSlot: number }> {
  const { day } = localTime(now, timezone);
  const since = new Date(now.getTime() - RECENT_MS).toISOString();
  const rows = await db
    .select({
      day: postQueuePosts.day,
      slot: postQueuePosts.slot,
      postedAt: postQueuePosts.postedAt,
    })
    .from(postQueuePosts)
    .where(sql`${postQueuePosts.day} = ${day} OR ${postQueuePosts.postedAt} >= ${since}`);
  const count = rows.filter((r) => localTime(new Date(r.postedAt), timezone).day === day).length;
  const taken = rows.filter((r) => r.day === day).map((r) => r.slot);
  return { day, count, nextSlot: Math.max(count, ...taken) + 1 };
}

/**
 * Takes a place in the day for an item, as the first statement of the batch
 * that publishes it. It fails, and with it the whole batch, when the place is
 * taken (primary key), or when the item is no longer waiting, postable and,
 * for the job, the queue isn't running (`item_id` comes out NULL).
 */
function claimOp(
  db: Db,
  claim: { itemId: string; day: string; slot: number; at: string },
  onlyIf: SQL,
): Op {
  return db.insert(postQueuePosts).values({
    day: claim.day,
    slot: claim.slot,
    itemId: sql`(SELECT q.item_id FROM post_queue q JOIN items i ON i.id = q.item_id
      WHERE q.item_id = ${claim.itemId} AND q.skipped_at IS NULL AND ${POSTABLE} AND ${onlyIf})`,
    postedAt: claim.at,
  });
}

/** Why a claim failed: `taken` (the place), `gone` (the item), or null for anything else. */
function claimFailure(err: unknown): 'taken' | 'gone' | null {
  for (let e: unknown = err; e instanceof Error; e = e.cause) {
    if (/UNIQUE constraint failed: post_queue_posts\./.test(e.message)) return 'taken';
    if (/NOT NULL constraint failed: post_queue_posts\.item_id/.test(e.message)) return 'gone';
  }
  return null;
}

/** Items looked at in one run at most; the rest wait an hour. */
const RUN_ATTEMPTS = 25;
/** After this many unexpected failures in one run, the trouble isn't the items: stop. */
const RUN_ERRORS = 2;

export interface QueueRun {
  posted: string[];
  skipped: Array<{ id: string; reason: QueueSkipReason }>;
}

/**
 * The hourly job: posts what is due now, at most the set number for today
 * (the owner's timezone). An item that can't be posted is taken out of the
 * line with its reason, and the next one goes instead.
 */
export async function postFromQueue(d1: D1Database, now: Date = new Date()): Promise<QueueRun> {
  const db = drizzle(d1);
  const result: QueueRun = { posted: [], skipped: [] };
  let errors = 0;
  for (let i = 0; i < RUN_ATTEMPTS && errors < RUN_ERRORS; i++) {
    // Read again each time round: the owner may be changing things meanwhile.
    const state = await queueState(d1);
    if (!state || state.paused || localTime(now, state.timezone).hour < state.hour) break;
    const today = await postsToday(db, state.timezone, now);
    if (today.count >= state.perDay) break;
    const [next] = await db
      .select({ id: postQueue.itemId })
      .from(postQueue)
      .where(isNull(postQueue.skippedAt))
      .orderBy(...LINE)
      .limit(1);
    if (!next) break;
    // Several in one run: a millisecond apart, so the site keeps their order.
    const at = new Date(now.getTime() + result.posted.length);
    try {
      await setItemStatus(d1, next.id, 'public', QUEUE_ACTOR, at, [
        claimOp(
          db,
          { itemId: next.id, day: today.day, slot: today.nextSlot, at: at.toISOString() },
          sql`EXISTS (SELECT 1 FROM post_queue_state s
                WHERE s.paused = 0 AND s.per_day > ${today.count})`,
        ),
      ]);
      result.posted.push(next.id);
    } catch (err) {
      const failure = claimFailure(err);
      if (failure === 'taken') break; // another run is posting: leave today to it
      if (failure === 'gone') continue; // changed a moment ago: look again
      if (err instanceof DomainError && err.code === 'not_found') continue;
      const blocked =
        err instanceof DomainError && err.code === 'cannot_publish'
          ? (err.details['reasons'] as QueueSkipReason[] | undefined)?.[0]
          : undefined;
      if (!blocked) {
        errors++;
        logEvent('error', 'queue_post_failed', {
          item: next.id,
          error: err instanceof Error ? err.name : 'error',
        });
      }
      const reason = blocked ?? 'error';
      if (await skip(db, next.id, reason, now)) result.skipped.push({ id: next.id, reason });
    }
  }
  return result;
}

/** Takes an item out of the line, with why. False if it had already left (it was posted after all). */
async function skip(db: Db, itemId: string, reason: QueueSkipReason, now: Date): Promise<boolean> {
  const at = now.toISOString();
  const waiting = and(eq(postQueue.itemId, itemId), isNull(postQueue.skippedAt));
  const [row] = await db.select({ id: postQueue.itemId }).from(postQueue).where(waiting);
  if (!row) return false;
  await run(db, [
    db.update(postQueue).set({ skippedAt: at, skipReason: reason }).where(waiting),
    audit(db, 'item', QUEUE_ACTOR, 'queue.skip', itemId, { reason }, at),
  ]);
  return true;
}

/**
 * "Post now": the owner posts a waiting item by hand, whatever the hour, the
 * day's number or a pause. It counts as one of today's, so the job posts that
 * many fewer.
 */
export async function postNow(
  d1: D1Database,
  itemId: string,
  actor: string,
  now: Date = new Date(),
): Promise<void> {
  const db = drizzle(d1);
  const timezone = (await queueState(d1))?.timezone ?? 'UTC';
  for (let tries = 1; ; tries++) {
    const today = await postsToday(db, timezone, now);
    try {
      await setItemStatus(d1, itemId, 'public', actor, now, [
        claimOp(
          db,
          { itemId, day: today.day, slot: today.nextSlot, at: now.toISOString() },
          sql`1`,
        ),
      ]);
      return;
    } catch (err) {
      const failure = claimFailure(err);
      if (failure === 'gone') throw new DomainError('conflict', { reasons: ['not_in_queue'] });
      // The job took that place at the same moment: take the next one.
      if (failure !== 'taken' || tries >= 5) throw err;
    }
  }
}

// ------------------------------------------------------------------ reading

export interface QueueRow {
  id: string;
  title: string;
  /** Set for an item that was public before: it keeps that date when posted. */
  postedAt: string | null;
}
export interface QueueWaiting extends QueueRow {
  /** When it should be posted, if nothing before it is skipped; null while nothing is being posted. */
  expected: Date | null;
}
export interface QueueSkipped extends QueueRow {
  skippedAt: string;
  reason: QueueSkipReason;
  /** For `changed`: who changed it. */
  by: string | null;
  /** What would still stop it now; empty = it can be approved again. */
  blockers: string[];
}
export interface QueueView {
  state: PostQueueState | null;
  postedToday: number;
  waiting: QueueWaiting[];
  skipped: QueueSkipped[];
  last: { id: string; title: string; postedAt: string } | null;
}

const running = (state: PostQueueState | null): state is PostQueueState =>
  state !== null && !state.paused;

/** Everything the Queue page shows. */
export async function readQueue(d1: D1Database, now: Date = new Date()): Promise<QueueView> {
  const db = drizzle(d1);
  const [rows, lastRows] = await db.batch([
    db
      .select({
        id: items.id,
        title: items.title,
        postedAt: items.postedAt,
        skippedAt: postQueue.skippedAt,
        reason: postQueue.skipReason,
        by: postQueue.skippedBy,
      })
      .from(postQueue)
      .innerJoin(items, eq(items.id, postQueue.itemId))
      .orderBy(...LINE),
    db
      .select({ id: items.id, title: items.title, postedAt: postQueuePosts.postedAt })
      .from(postQueuePosts)
      .innerJoin(items, eq(items.id, postQueuePosts.itemId))
      .orderBy(sql`${postQueuePosts.postedAt} DESC`)
      .limit(1),
  ]);
  const state = await queueState(d1);
  const postedToday = (await postsToday(db, state?.timezone ?? 'UTC', now)).count;
  const waiting = rows.filter((r) => r.skippedAt === null);
  const out = rows.filter((r) => r.skippedAt !== null);
  const dates = running(state) ? expectedPosts(state, now, postedToday, waiting.length) : [];
  const blockers = await publishBlockersFor(
    d1,
    out.map((r) => r.id),
  );
  return {
    state,
    postedToday,
    waiting: waiting.map((r, i) => ({
      id: r.id,
      title: r.title,
      postedAt: r.postedAt,
      expected: dates[i] ?? null,
    })),
    skipped: out.map((r) => ({
      id: r.id,
      title: r.title,
      postedAt: r.postedAt,
      skippedAt: r.skippedAt ?? '',
      reason: r.reason ?? 'error',
      by: r.by,
      blockers: blockers.get(r.id)?.reasons ?? [],
    })),
    last: lastRows[0] ?? null,
  };
}

/** One item's place, for its editor; null when it isn't in the queue. */
export interface QueuePlace {
  /** From 1; null when it was skipped. */
  place: number | null;
  expected: Date | null;
  timezone: string | null;
  skipped: { reason: QueueSkipReason; by: string | null } | null;
}

export async function queuePlace(
  d1: D1Database,
  itemId: string,
  now: Date = new Date(),
): Promise<QueuePlace | null> {
  const db = drizzle(d1);
  const [row] = await db.select().from(postQueue).where(eq(postQueue.itemId, itemId));
  if (!row) return null;
  const state = await queueState(d1);
  const timezone = state?.timezone ?? null;
  if (row.skippedAt !== null) {
    const skipped = { reason: row.skipReason ?? 'error', by: row.skippedBy };
    return { place: null, expected: null, timezone, skipped };
  }
  const before = await db.get<{ n: number }>(sql`
    SELECT count(*) AS n FROM post_queue WHERE skipped_at IS NULL
      AND (position < ${row.position} OR (position = ${row.position} AND item_id < ${itemId}))`);
  const place = (before?.n ?? 0) + 1;
  const expected = running(state)
    ? expectedPosts(state, now, (await postsToday(db, state.timezone, now)).count, place).at(-1)
    : undefined;
  return { place, expected: expected ?? null, timezone, skipped: null };
}

/** Which of these items are in the queue (for the item list): waiting, or skipped. */
export async function queuedAmong(
  d1: D1Database,
  itemIds: readonly string[],
): Promise<Map<string, 'waiting' | 'skipped'>> {
  const db = drizzle(d1);
  const out = new Map<string, 'waiting' | 'skipped'>();
  for (const part of slices(itemIds)) {
    const rows = await db
      .select({ id: postQueue.itemId, skippedAt: postQueue.skippedAt })
      .from(postQueue)
      .where(
        sql`${postQueue.itemId} IN (${sql.join(
          part.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      );
    for (const r of rows) out.set(r.id, r.skippedAt === null ? 'waiting' : 'skipped');
  }
  return out;
}

export interface QueueNote {
  waiting: number;
  skipped: number;
  paused: boolean;
  /** Days of posts left while posting; null when it isn't running low. */
  lowDays: number | null;
}

/** The dashboard's note about the queue, or null when there is nothing to say. */
export async function queueNote(d1: D1Database): Promise<QueueNote | null> {
  const db = drizzle(d1);
  const [state, counts] = await Promise.all([
    queueState(d1),
    db.get<{ waiting: number; skipped: number }>(sql`
      SELECT count(*) - count(skipped_at) AS waiting, count(skipped_at) AS skipped FROM post_queue`),
  ]);
  const waiting = counts?.waiting ?? 0;
  const skipped = counts?.skipped ?? 0;
  const days = running(state) ? Math.ceil(waiting / state.perDay) : null;
  const lowDays = days !== null && days <= QUEUE_LOW_DAYS ? days : null;
  // Not posting (paused, or no schedule yet) matters only while something waits.
  const paused = !running(state) && waiting > 0;
  if (skipped === 0 && lowDays === null && !paused) return null;
  return { waiting, skipped, paused, lowDays };
}
