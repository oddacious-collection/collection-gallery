/**
 * The posting queue (Train 19, D-222): only what the owner approved is
 * posted, in order, at most the set number a day, through the one publishing
 * path; whatever can't be posted steps aside with its reason.
 */
import { env } from 'cloudflare:workers';
import { drizzle } from 'drizzle-orm/d1';
import { beforeEach, describe, expect, it } from 'vitest';
import { audit, run } from '../src/admin/db-util.ts';
import { createField, setCategoryFields, setItemFieldValues } from '../src/admin/fields.ts';
import {
  createItem,
  restoreItem,
  setItemCategories,
  setItemStatus,
  setItemTags,
  trashItem,
  updateItem,
} from '../src/admin/items.ts';
import { purgeRemovedMedia, removeMedia, reorderMedia, setMediaAlt } from '../src/admin/media.ts';
import {
  QUEUE_ACTOR,
  approveForQueue,
  approveOne,
  moveInQueue,
  postFromQueue,
  postNow,
  queueNote,
  queuePlace,
  queuedAmong,
  readQueue,
  removeFromQueue,
  saveQueueSchedule,
  setQueuePaused,
} from '../src/admin/post-queue.ts';
import { recordPublicChanges } from '../src/admin/search-engines.ts';
import { bulkItems, saveReview } from '../src/admin/review.ts';
import {
  FOREIGN_KEYS_SQL,
  PRIMARY_KEYS_SQL,
  exportDatabase,
  restoreStatements,
  tableKeys,
} from '../src/backup/index.ts';
import { postQueuePosts } from '../src/db/schema.ts';
import { ACTOR, count, insertCategory, insertMedia } from './db-helpers.ts';

const DB = env.DB;
const OTHER = 'assistant:drafts';
/** 09:47 in Berlin (UTC+1 in January), day by day. */
const at = (day: number, hourUtc = 8, minute = 47) =>
  new Date(Date.UTC(2027, 0, day, hourUtc, minute));
const APPROVED = at(3, 12, 0);

let cat = '';
let field = '';
let n = 0;
async function draft(title = `Thing ${++n}`) {
  const item = await createItem(DB, { title }, ACTOR, at(1));
  await setItemCategories(DB, item.id, [cat], ACTOR, at(1));
  await insertMedia(item.id);
  return item.id;
}
/** `k` approved drafts, in order. */
async function queued(k: number) {
  const ids: string[] = [];
  for (let i = 0; i < k; i++) ids.push(await draft());
  const results = await approveForQueue(DB, ids, ACTOR, APPROVED);
  expect(results.every((r) => r.ok)).toBe(true);
  return ids;
}
const schedule = (perDay = 1, hour = 9, timezone = 'Europe/Berlin') =>
  saveQueueSchedule(DB, { perDay, hour, timezone }, ACTOR, at(2));
const status = async (id: string) =>
  (await DB.prepare('SELECT status FROM items WHERE id = ?').bind(id).first<{ status: string }>())
    ?.status;
const line = async () => (await readQueue(DB, at(4, 0))).waiting.map((w) => w.id);
const skippedReasons = async () =>
  Object.fromEntries((await readQueue(DB, at(4, 0))).skipped.map((s) => [s.id, s.reason]));

beforeEach(async () => {
  await DB.batch(
    ['post_queue', 'post_queue_posts', 'post_queue_state', 'audit_log', 'items'].map((t) =>
      DB.prepare(`DELETE FROM ${t}`),
    ),
  );
  if (cat) return;
  cat = await insertCategory('Queue test', 'queue-test');
  field = (await createField(DB, { label: 'Metal', type: 'text' }, ACTOR)).id;
  await setCategoryFields(DB, cat, [field], ACTOR);
});

describe('approving', () => {
  it('adds ready drafts in order, and says why for the rest', async () => {
    const ready = await draft();
    const bare = (await createItem(DB, { title: 'Bare' }, ACTOR)).id;
    const wish = (await createItem(DB, { title: 'Wish', kind: 'wishlist' }, ACTOR)).id;
    const [pub, priv, gone] = [await draft(), await draft(), await draft()];
    await setItemStatus(DB, pub, 'public', ACTOR);
    await setItemStatus(DB, priv, 'private', ACTOR);
    await trashItem(DB, gone, ACTOR);
    const second = await draft();
    const results = await approveForQueue(
      DB,
      [ready, bare, wish, pub, priv, gone, '01ARZ3NDEKTSV4RRFFQ69G5FAV', second, ready],
      ACTOR,
    );
    expect(results).toEqual([
      { id: ready, ok: true },
      { id: bare, ok: false, reasons: ['needs_category', 'needs_media'] },
      { id: wish, ok: false, reasons: ['wishlist', 'needs_category', 'needs_media'] },
      { id: pub, ok: false, reasons: ['already_public'] },
      { id: priv, ok: false, reasons: ['not_a_draft'] },
      { id: gone, ok: false, reasons: ['in_trash'] },
      { id: '01ARZ3NDEKTSV4RRFFQ69G5FAV', ok: false, reasons: ['not_found'] },
      { id: second, ok: true },
    ]);
    expect(await line()).toEqual([ready, second]);
    // Still a draft, untouched (INV-1).
    expect(await status(ready)).toBe('draft');
    await expect(approveOne(DB, bare, ACTOR)).rejects.toMatchObject({
      code: 'cannot_publish',
      details: { reasons: ['needs_category', 'needs_media'] },
    });
  });

  it('keeps the place of an item approved twice', async () => {
    const [a, b] = await queued(2);
    await approveOne(DB, a ?? '', ACTOR, at(3, 13));
    expect(await line()).toEqual([a, b]);
  });

  it('works from the bulk bar and the review queue', async () => {
    const id = await draft();
    const bare = (await createItem(DB, { title: 'Bare' }, ACTOR)).id;
    expect(await bulkItems(DB, { ids: [id, bare], action: 'queue' }, ACTOR)).toEqual([
      { id, ok: true },
      { id: bare, ok: false, reasons: ['needs_category', 'needs_media'] },
    ]);
    const imported = async (title: string) =>
      (await createItem(DB, { title }, ACTOR, at(1), { importKey: `ig:${title}` })).id;
    const save = { title: 'Reviewed', description: 'Text', tags: [], then: 'queue' as const };
    const good = await imported('good');
    await insertMedia(good);
    expect(await saveReview(DB, good, { ...save, categoryIds: [cat] }, ACTOR)).toEqual({
      published: false,
      queued: true,
    });
    const noPhoto = await imported('no-photo');
    expect(await saveReview(DB, noPhoto, { ...save, categoryIds: [cat] }, ACTOR)).toEqual({
      published: false,
      queued: false,
      reasons: ['needs_media'],
    });
    expect(await line()).toEqual([id, good]);
  });
});

describe('posting', () => {
  it('posts one a day, in order, from the chosen hour, as its own actor', async () => {
    const [a, b, c] = (await queued(3)) as [string, string, string];
    await schedule();
    expect((await postFromQueue(DB, at(4, 7))).posted).toEqual([]); // 08:47 there
    expect((await postFromQueue(DB, at(4, 8))).posted).toEqual([a]); // 09:47
    expect((await postFromQueue(DB, at(4, 9))).posted).toEqual([]);
    expect((await postFromQueue(DB, at(4, 22))).posted).toEqual([]); // 23:47
    expect((await postFromQueue(DB, at(4, 23))).posted).toEqual([]); // 00:47, the next day
    expect((await postFromQueue(DB, at(5, 8))).posted).toEqual([b]);
    expect([await status(a), await status(b), await status(c)]).toEqual([
      'public',
      'public',
      'draft',
    ]);
    const item = await DB.prepare('SELECT posted_at FROM items WHERE id = ?')
      .bind(a)
      .first<{ posted_at: string }>();
    expect(item?.posted_at).toBe(at(4).toISOString());
    // The normal publishing path: revision, audit entry, search index.
    const entry = await DB.prepare(
      "SELECT actor_email, details FROM audit_log WHERE action = 'item.status' AND target_id = ?",
    )
      .bind(a)
      .first();
    expect(entry).toEqual({ actor_email: QUEUE_ACTOR, details: '{"from":"draft","to":"public"}' });
    expect(await count('search_index', 'item_id = ?', a)).toBe(1);
    expect(await line()).toEqual([c]);
  });

  it('does nothing before a schedule is saved, while paused, or with nothing waiting', async () => {
    const [a] = await queued(1);
    expect((await postFromQueue(DB, at(4))).posted).toEqual([]);
    await expect(setQueuePaused(DB, true, ACTOR)).rejects.toMatchObject({ code: 'conflict' });
    await schedule();
    await setQueuePaused(DB, true, ACTOR);
    await schedule(2); // changing the schedule doesn't end a pause
    expect((await postFromQueue(DB, at(4))).posted).toEqual([]);
    expect((await readQueue(DB, at(4))).waiting[0]?.expected).toBeNull();
    await setQueuePaused(DB, false, ACTOR);
    expect((await postFromQueue(DB, at(4))).posted).toEqual([a]);
    expect(await postFromQueue(DB, at(5))).toEqual({ posted: [], skipped: [] });
  });

  it('posts several a day in the order of the queue', async () => {
    const ids = await queued(4);
    await schedule(3);
    expect((await postFromQueue(DB, at(4))).posted).toEqual(ids.slice(0, 3));
    const { results } = await DB.prepare(
      "SELECT id FROM items WHERE status = 'public' ORDER BY posted_at",
    ).all<{ id: string }>();
    expect(results.map((r) => r.id)).toEqual(ids.slice(0, 3));
  });

  it('never catches up on missed days', async () => {
    const ids = await queued(5);
    await schedule();
    expect((await postFromQueue(DB, at(4))).posted).toEqual([ids[0]]);
    // The job didn't run for a week; the first run after it is late in the day.
    expect((await postFromQueue(DB, at(11, 15))).posted).toEqual([ids[1]]);
    expect((await postFromQueue(DB, at(11, 16))).posted).toEqual([]);
    expect((await postFromQueue(DB, at(12))).posted).toEqual([ids[2]]);
  });

  it('stays at the daily number when runs overlap', async () => {
    const ids = await queued(6);
    await schedule(2);
    for (let i = 0; i < 3; i++) {
      await Promise.all([1, 2, 3, 4].map(() => postFromQueue(DB, at(4))));
    }
    expect(await count('items', "status = 'public'")).toBe(2);
    expect(await count('post_queue_posts')).toBe(2);
    expect(await line()).toEqual(ids.slice(2));
    expect(await skippedReasons()).toEqual({});
  });

  it('undoes the whole post when its place in the day is taken', async () => {
    const [a] = (await queued(1)) as [string];
    await schedule();
    const place = (itemId: string) =>
      drizzle(DB)
        .insert(postQueuePosts)
        .values({ day: '2027-01-04', slot: 1, itemId, postedAt: at(4).toISOString() });
    await place('x');
    const again = place('y');
    await expect(setItemStatus(DB, a, 'public', QUEUE_ACTOR, at(4), [again])).rejects.toThrow();
    expect(await status(a)).toBe('draft');
    expect(await line()).toEqual([a]);
    expect(await count('audit_log', "action = 'item.status'")).toBe(0);
  });

  it('leaves no room for more when the timezone changes the same day', async () => {
    await queued(3);
    await schedule(1, 0, 'Asia/Tokyo');
    // 00:47 on the 5th in Tokyo is still the 4th in New York.
    expect((await postFromQueue(DB, at(4, 15))).posted).toHaveLength(1);
    await schedule(1, 0, 'America/New_York');
    expect((await postFromQueue(DB, at(4, 16))).posted).toEqual([]);
    expect((await postFromQueue(DB, at(5, 5))).posted).toHaveLength(1);
  });

  it('keeps the old date of an item that was public before', async () => {
    const id = await draft();
    await setItemStatus(DB, id, 'public', ACTOR, at(1));
    await setItemStatus(DB, id, 'draft', ACTOR, at(2));
    await approveOne(DB, id, ACTOR, APPROVED);
    expect((await readQueue(DB, at(4))).waiting[0]?.postedAt).toBe(at(1).toISOString());
    await schedule();
    await postFromQueue(DB, at(4));
    const row = await DB.prepare('SELECT status, posted_at FROM items WHERE id = ?')
      .bind(id)
      .first();
    expect(row).toEqual({ status: 'public', posted_at: at(1).toISOString() });
  });

  it('is noticed by the hourly look for search engines, with nothing queued in it', async () => {
    const [a, b] = (await queued(2)) as [string, string];
    await schedule();
    await recordPublicChanges(DB, { tell: true, now: at(4, 7) });
    await postFromQueue(DB, at(4));
    await recordPublicChanges(DB, { tell: true, now: at(4) });
    const { results } = await DB.prepare(
      "SELECT i.id, p.pending FROM public_pages p JOIN items i ON p.path = '/item/' || i.slug",
    ).all();
    expect(results).toEqual([{ id: a, pending: 1 }]);
    expect(await status(b)).toBe('draft');
  });
});

describe('an item that can’t be posted', () => {
  it('is skipped with its reason, and the next one goes instead', async () => {
    const [a, b, c, d] = (await queued(4)) as [string, string, string, string];
    await schedule();
    await setItemCategories(DB, a, [], ACTOR, at(3, 13)); // the owner's own edits
    await DB.prepare('UPDATE media SET deleted_at = ? WHERE item_id = ?').bind('x', b).run();
    const first = await postFromQueue(DB, at(4));
    expect(first).toEqual({
      posted: [c],
      skipped: [
        { id: a, reason: 'needs_category' },
        { id: b, reason: 'needs_media' },
      ],
    });
    expect(await count('audit_log', "action = 'queue.skip' AND actor_email = ?", QUEUE_ACTOR)).toBe(
      2,
    );
    // Not tried again by itself, even once it's fixed.
    await setItemCategories(DB, a, [cat], ACTOR, at(4, 10));
    expect((await postFromQueue(DB, at(5))).posted).toEqual([d]);
    expect((await readQueue(DB, at(5))).skipped.map((s) => [s.id, s.blockers])).toEqual([
      [a, []],
      [b, ['needs_media']],
    ]);
    // Approved again, it joins the end.
    const e = await draft();
    await approveForQueue(DB, [e, a], ACTOR, at(5, 10));
    expect(await line()).toEqual([e, a]);
  });

  it('doesn’t block the queue when publishing fails in an unforeseen way', async () => {
    const [a, b] = (await queued(2)) as [string, string];
    await schedule();
    await DB.prepare(
      `CREATE TRIGGER test_boom BEFORE UPDATE OF status ON items WHEN NEW.id = '${a}'
       BEGIN SELECT RAISE(ABORT, 'boom'); END`,
    ).run();
    try {
      expect(await postFromQueue(DB, at(4))).toEqual({
        posted: [b],
        skipped: [{ id: a, reason: 'error' }],
      });
    } finally {
      await DB.prepare('DROP TRIGGER test_boom').run();
    }
  });
});

describe('leaving the queue', () => {
  const changes: Array<[string, (id: string, media: string, actor: string) => Promise<unknown>]> = [
    ['the text', (id, _m, who) => updateItem(DB, id, { description: 'New' }, who, at(3, 14))],
    ['the categories', (id, _m, who) => setItemCategories(DB, id, [cat], who, at(3, 14))],
    ['the tags', (id, _m, who) => setItemTags(DB, id, ['iron'], who, at(3, 14))],
    [
      'the fields',
      (id, _m, who) => setItemFieldValues(DB, id, { [field]: 'Iron' }, who, at(3, 14)),
    ],
    ['an alt text', (_id, m, who) => setMediaAlt(DB, m, 'Seen from above', who, at(3, 14))],
    ['the photo order', (id, m, who) => reorderMedia(DB, id, [m], who, at(3, 14))],
    ['a removed photo', (_id, m, who) => removeMedia(DB, m, who, at(3, 14))],
  ];
  it.each(changes)(
    'the owner changing %s keeps it; anyone else takes it out',
    async (_, change) => {
      const [mine, theirs, bystander] = (await queued(3)) as [string, string, string];
      const photo = async (id: string) =>
        (
          await DB.prepare('SELECT id FROM media WHERE item_id = ?')
            .bind(id)
            .first<{ id: string }>()
        )?.id ?? '';
      await change(mine, await photo(mine), ACTOR);
      await change(theirs, await photo(theirs), OTHER);
      expect(await line()).toEqual([mine, bystander]);
      const [out] = (await readQueue(DB, at(4, 0))).skipped;
      expect(out).toMatchObject({ id: theirs, reason: 'changed', by: OTHER });
      await schedule(3);
      expect((await postFromQueue(DB, at(4))).posted).not.toContain(theirs);
      expect(await status(theirs)).toBe('draft');
    },
  );

  it('the trash, private, the wishlist, publishing and Remove all take it out', async () => {
    const [a, b, c, d, e, f] = (await queued(6)) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    await trashItem(DB, a, ACTOR);
    await restoreItem(DB, a, ACTOR); // coming back doesn't approve it again
    await setItemStatus(DB, b, 'private', ACTOR);
    await updateItem(DB, c, { kind: 'wishlist' }, ACTOR);
    await setItemStatus(DB, d, 'public', ACTOR);
    await removeFromQueue(DB, e, ACTOR);
    expect(await line()).toEqual([f]);
    expect(await skippedReasons()).toEqual({});
    await expect(removeFromQueue(DB, e, ACTOR)).rejects.toMatchObject({
      details: { reasons: ['not_in_queue'] },
    });
  });

  it('clean-up of long-removed photos, and entries older than the approval, don’t count', async () => {
    const id = await draft();
    const extra = await insertMedia(id, 1);
    await removeMedia(DB, extra, ACTOR, new Date('2026-06-01T00:00:00Z'));
    await approveOne(DB, id, ACTOR, APPROVED);
    expect(await purgeRemovedMedia(DB, env, at(3, 20))).toBe(1);
    const db = drizzle(DB);
    await run(db, [audit(db, 'item', OTHER, 'item.update', id, {}, at(3, 11).toISOString())]);
    expect(await line()).toEqual([id]);
  });
});

describe('order and Post now', () => {
  it('moves an item to a place, and refuses one that isn’t waiting', async () => {
    const [a, b, c, d] = (await queued(4)) as [string, string, string, string];
    expect(await moveInQueue(DB, { itemId: c, to: 1 }, ACTOR)).toEqual([c, a, b, d]);
    expect(await moveInQueue(DB, { itemId: c, to: 2 }, ACTOR)).toEqual([a, c, b, d]);
    expect(await moveInQueue(DB, { itemId: a, to: 99 }, ACTOR)).toEqual([c, b, d, a]);
    expect(await line()).toEqual([c, b, d, a]);
    const late = await draft();
    await approveOne(DB, late, ACTOR);
    expect(await line()).toEqual([c, b, d, a, late]);
    await removeFromQueue(DB, b, ACTOR);
    await expect(moveInQueue(DB, { itemId: b, to: 1 }, ACTOR)).rejects.toMatchObject({
      code: 'conflict',
    });
  });

  it('Post now works while paused, and counts as one of the day’s', async () => {
    const [a, b, c, d] = (await queued(4)) as [string, string, string, string];
    await schedule(2);
    await setQueuePaused(DB, true, ACTOR);
    await postNow(DB, c, ACTOR, at(4, 6));
    expect(await status(c)).toBe('public');
    await setQueuePaused(DB, false, ACTOR);
    expect((await postFromQueue(DB, at(4))).posted).toEqual([a]);
    // Past the day's number, by hand only.
    await postNow(DB, d, ACTOR, at(4, 10));
    expect((await postFromQueue(DB, at(4, 11))).posted).toEqual([]);
    await expect(postNow(DB, d, ACTOR, at(4, 12))).rejects.toMatchObject({
      details: { reasons: ['not_in_queue'] },
    });
    expect(await line()).toEqual([b]);
  });

  it('posts an item once when Post now meets the job', async () => {
    const [a, b] = (await queued(2)) as [string, string];
    await schedule();
    const [, byHand] = await Promise.allSettled([
      postFromQueue(DB, at(4)),
      postNow(DB, a, ACTOR, at(4)),
    ]);
    expect(await count('post_queue_posts', 'item_id = ?', a)).toBeLessThanOrEqual(1);
    // Post now either posted it, or says it was posted a moment ago.
    if (byHand.status === 'rejected') {
      expect(byHand.reason).toMatchObject({ details: { reasons: ['not_in_queue'] } });
    }
    expect(await status(a)).toBe('public');
    expect(await status(b)).toBe('draft');
  });
});

describe('what the admin shows', () => {
  it('gives each item its place and date, and the dashboard its note', async () => {
    expect(await queueNote(DB)).toBeNull();
    const ids = (await queued(4)) as [string, string, string, string];
    expect(await queueNote(DB)).toEqual({ waiting: 4, skipped: 0, paused: true, lowDays: null });
    await schedule();
    expect(await queueNote(DB)).toBeNull();
    await postFromQueue(DB, at(4));
    expect(await queueNote(DB)).toEqual({ waiting: 3, skipped: 0, paused: false, lowDays: 3 });
    const view = await readQueue(DB, at(4, 9, 0));
    expect(view.postedToday).toBe(1);
    expect(view.last?.id).toBe(ids[0]);
    expect(view.waiting.map((w) => w.expected?.toISOString())).toEqual(
      [5, 6, 7].map((d) => at(d).toISOString()),
    );
    expect(await queuePlace(DB, ids[2], at(4, 9, 0))).toEqual({
      place: 2,
      expected: at(6),
      timezone: 'Europe/Berlin',
      skipped: null,
    });
    expect(await queuePlace(DB, ids[0])).toBeNull();
    expect([...(await queuedAmong(DB, ids)).keys()].sort()).toEqual(ids.slice(1).sort());
  });

  it('refuses a schedule that makes no sense', async () => {
    const bad = [
      { perDay: 0, hour: 9, timezone: 'UTC' },
      { perDay: 11, hour: 9, timezone: 'UTC' },
      { perDay: 1, hour: 24, timezone: 'UTC' },
      { perDay: 1, hour: 9, timezone: 'Mars/Olympus' },
      { perDay: 1, hour: 9, timezone: '+01:00' },
    ];
    for (const s of bad) await expect(saveQueueSchedule(DB, s, ACTOR)).rejects.toThrow();
    expect((await readQueue(DB)).state).toBeNull();
  });
});

it('survives a backup and restore, approvals included', async () => {
  const [a, b, c] = (await queued(3)) as [string, string, string];
  await schedule(1, 21, 'America/New_York');
  await setQueuePaused(DB, true, ACTOR);
  await updateItem(DB, b, { title: 'Theirs' }, OTHER, at(3, 14));
  await approveOne(DB, b, ACTOR, at(3, 15)); // looked at and approved again
  await updateItem(DB, c, { title: 'Theirs' }, OTHER, at(3, 16));
  await postNow(DB, a, ACTOR, at(4));
  const before = await exportDatabase(DB);
  const [fks, pks] = await Promise.all([
    DB.prepare(FOREIGN_KEYS_SQL).all<{ tbl: string; col: string; ref: string; nn: number }>(),
    DB.prepare(PRIMARY_KEYS_SQL).all<{ tbl: string; col: string }>(),
  ]);
  // Empty every table, then load the export as a restore does (backup.test.ts).
  await DB.batch(
    [
      'PRAGMA defer_foreign_keys = true',
      ...Object.keys(before.tables)
        .filter((t) => t !== 'd1_migrations')
        .map((t) => `DELETE FROM "${t}"`),
    ].map((x) => DB.prepare(x)),
  );
  for (const s of restoreStatements(before, tableKeys(fks.results, pks.results))) {
    for (const x of s.startsWith('DELETE FROM search_index;') ? s.split(';\n') : [s]) {
      if (x.trim()) await DB.prepare(x).run();
    }
  }
  const after = await exportDatabase(DB);
  for (const t of ['post_queue', 'post_queue_posts', 'post_queue_state', 'audit_log']) {
    expect(after.tables[t], t).toEqual(before.tables[t]);
  }
  expect(await line()).toEqual([b]);
  expect(await skippedReasons()).toEqual({ [c]: 'changed' });
});
