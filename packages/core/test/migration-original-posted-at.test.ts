/**
 * D-206, migration 0027: the data step that moves imported items' Instagram
 * dates out of the public `posted_at` into the admin-only
 * `original_posted_at`, and gives `posted_at` the time each item was first
 * published here. The test runs the migration's own UPDATE (from the
 * migration file, as Wrangler applies it) on rows seeded the way the old
 * importer left them, then runs it again to show it is idempotent.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

const migration = env.TEST_MIGRATIONS.find((m) => m.name.startsWith('0027_'));
const dataStep = migration?.queries.find((q) => q.includes('UPDATE `items` SET'));

const IG = '2014-05-02T18:30:00.000Z';
const CREATED = '2026-11-28T10:00:00.000Z';
const KEY = (n: number) => `ig:${1_399_055_400 + n}:${'f'.repeat(64)}`;

let seq = 0;
const id = (letter: string) => `01MGRT${letter}${String(seq++).padStart(19, '0')}`;

async function item(o: {
  status: 'draft' | 'private' | 'public';
  postedAt: string | null;
  importKey: string | null;
}): Promise<string> {
  const itemId = id('T');
  await env.DB.prepare(
    `INSERT INTO items (id, slug, kind, status, title, posted_at, import_key, created_at, updated_at)
     VALUES (?, ?, 'owned', ?, 'Migrated', ?, ?, ?, ?)`,
  )
    .bind(itemId, itemId.toLowerCase(), o.status, o.postedAt, o.importKey, CREATED, CREATED)
    .run();
  return itemId;
}

async function statusAudit(itemId: string, at: string, from: string, to: string) {
  await env.DB.prepare(
    `INSERT INTO audit_log (id, at, actor_email, action, target_type, target_id, details)
     VALUES (?, ?, 'owner@example.test', 'item.status', 'item', ?, ?)`,
  )
    .bind(id('A'), at, itemId, JSON.stringify({ from, to }))
    .run();
}

async function revision(itemId: string, at: string, status: string) {
  await env.DB.prepare(
    'INSERT INTO item_revisions (id, item_id, snapshot, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(id('R'), itemId, JSON.stringify({ v: 1, item: { status } }), at)
    .run();
}

async function dates(itemId: string) {
  return env.DB.prepare(
    'SELECT posted_at AS postedAt, original_posted_at AS originalPostedAt FROM items WHERE id = ?',
  )
    .bind(itemId)
    .first<{ postedAt: string | null; originalPostedAt: string | null }>();
}

describe('migration 0027 data step (D-206)', () => {
  it('is in the migration', () => {
    expect(migration).toBeDefined();
    expect(dataStep).toBeDefined();
  });

  it('moves Instagram dates aside and dates items by their first publish here', async () => {
    // Imported, public: published, made private, published again. The first
    // publish counts.
    const published = await item({ status: 'public', postedAt: IG, importKey: KEY(1) });
    await statusAudit(published, '2026-12-10T08:00:00.000Z', 'draft', 'public');
    await statusAudit(published, '2026-12-11T08:00:00.000Z', 'public', 'private');
    await statusAudit(published, '2026-12-12T08:00:00.000Z', 'private', 'public');
    await revision(published, '2026-12-10T08:00:00.000Z', 'public');

    // Imported, private now, once public, but no audit entry: its revisions tell.
    const byRevision = await item({ status: 'private', postedAt: IG, importKey: KEY(2) });
    await revision(byRevision, '2026-12-01T00:00:00.000Z', 'draft');
    await revision(byRevision, '2026-12-05T00:00:00.000Z', 'public');
    await revision(byRevision, '2026-12-06T00:00:00.000Z', 'private');

    // Imported, public, with neither: when it was created.
    const noTrace = await item({ status: 'public', postedAt: IG, importKey: KEY(3) });

    // Imported, never public: a draft, and a private item made private straight from draft.
    const draft = await item({ status: 'draft', postedAt: IG, importKey: KEY(4) });
    await revision(draft, '2026-12-01T00:00:00.000Z', 'draft');
    const neverPublic = await item({ status: 'private', postedAt: IG, importKey: KEY(5) });
    await statusAudit(neverPublic, '2026-12-02T00:00:00.000Z', 'draft', 'private');

    // Made by hand: posted_at already means "first published here".
    const handMade = await item({
      status: 'public',
      postedAt: '2026-10-01T00:00:00.000Z',
      importKey: null,
    });
    await statusAudit(handMade, '2026-10-01T00:00:00.000Z', 'draft', 'public');

    // Imported, but the owner cleared its date: nothing to move.
    const cleared = await item({ status: 'public', postedAt: null, importKey: KEY(6) });
    await statusAudit(cleared, '2026-12-03T00:00:00.000Z', 'draft', 'public');

    const expected = {
      [published]: { postedAt: '2026-12-10T08:00:00.000Z', originalPostedAt: IG },
      [byRevision]: { postedAt: '2026-12-05T00:00:00.000Z', originalPostedAt: IG },
      [noTrace]: { postedAt: CREATED, originalPostedAt: IG },
      [draft]: { postedAt: null, originalPostedAt: IG },
      [neverPublic]: { postedAt: null, originalPostedAt: IG },
      [handMade]: { postedAt: '2026-10-01T00:00:00.000Z', originalPostedAt: null },
      [cleared]: { postedAt: null, originalPostedAt: null },
    };

    await env.DB.prepare(String(dataStep)).run();
    for (const [itemId, want] of Object.entries(expected))
      expect(await dates(itemId)).toEqual(want);

    // Idempotent: a second run changes nothing (no publish date becomes an "original" one).
    await env.DB.prepare(String(dataStep)).run();
    for (const [itemId, want] of Object.entries(expected))
      expect(await dates(itemId)).toEqual(want);
  });
});
