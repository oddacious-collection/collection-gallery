/**
 * The "what will move" report (M7 step 6, pre-move review; D-113 (13)):
 * what it lists, what it leaves out, the spreadsheet, and that it only reads.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem, trashItem } from '../src/admin/items.ts';
import { removeMedia } from '../src/admin/media.ts';
import {
  MOVE_CSV_COLUMNS,
  MOVE_TABLES,
  moveReport,
  moveReportSheet,
  type MoveReport,
} from '../src/admin/move-report.ts';
import { readCsv, writeCsv } from '../src/import/csv.ts';
import { ulid, randomKey } from '../src/ids.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';

const now = () => new Date().toISOString();

async function imported(title: string): Promise<string> {
  const item = await createItem(env.DB, { title }, ACTOR);
  await env.DB.prepare('UPDATE items SET import_key = ? WHERE id = ?')
    .bind(`ig:${Math.random()}`, item.id)
    .run();
  return item.id;
}

async function tag(name: string, ...itemIds: string[]): Promise<string> {
  const id = ulid();
  await env.DB.prepare('INSERT INTO tags (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, name, `${name}-${id}`.toLowerCase(), now())
    .run();
  for (const itemId of itemIds)
    await env.DB.prepare('INSERT INTO item_tags (item_id, tag_id) VALUES (?, ?)')
      .bind(itemId, id)
      .run();
  return id;
}

async function categorize(categoryId: string, itemId: string): Promise<void> {
  await env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)')
    .bind(itemId, categoryId)
    .run();
}

async function valuation(itemId: string, source: string, id = ulid()): Promise<string> {
  await env.DB.prepare(
    `INSERT INTO valuations (id, item_id, date, value_cents, currency, source, note, created_at)
     VALUES (?, ?, '2026-11-30', 12345, 'USD', ?, '', ?)`,
  )
    .bind(id, itemId, source, now())
    .run();
  return id;
}

const ids = (r: MoveReport, section: string) =>
  r.rows.filter((x) => x.section === section).map((x) => x.id);

async function allCounts(): Promise<Record<string, number>> {
  return Object.fromEntries((await moveReport(env.DB)).tables.map((t) => [t.table, t.rows]));
}

describe('what will move (M7 step 6)', () => {
  it('lists records, grants, hand-made items, unused tags and categories, the inbox and the trash', async () => {
    const real = await imported('A real meteorite');
    const handMade = (await createItem(env.DB, { title: 'iPhone test item' }, ACTOR)).id;
    const trashedReal = await imported('Trashed real item');
    await trashItem(env.DB, trashedReal, ACTOR);
    const trashedHandMade = (await createItem(env.DB, { title: 'Trashed test item' }, ACTOR)).id;
    await trashItem(env.DB, trashedHandMade, ACTOR);

    const v = await valuation(real, 'Auction estimate');
    const p = ulid();
    await env.DB.prepare(
      `INSERT INTO provenance_events (id, item_id, date, type, counterparty, description, created_at)
       VALUES (?, ?, '2020-01-02', 'acquired', 'A dealer', 'Bought at a show', ?)`,
    )
      .bind(p, real, now())
      .run();
    const d = ulid();
    await env.DB.prepare(
      `INSERT INTO documents (id, item_id, key, filename, mime, size, created_at)
       VALUES (?, ?, ?, 'certificate.pdf', 'application/pdf', 20480, ?)`,
    )
      .bind(d, real, randomKey(), now())
      .run();
    const g = ulid();
    await env.DB.prepare(
      `INSERT INTO permission_grants (id, requester_name, requester_email, item_id, granted_on, created_at, item_title)
       VALUES (?, 'A Requester', 'requester@example.test', ?, '2026-12-01', ?, 'A real meteorite')`,
    )
      .bind(g, real, now())
      .run();

    const usedByReal = await tag('used-by-real', real, handMade);
    const onlyHandMade = await tag('only-hand-made', handMade);
    const unused = await tag('unused');
    const realCat = await insertCategory('Real category', `real-${ulid()}`);
    await categorize(realCat, real);
    const unusedCat = await insertCategory('Empty category', `empty-${ulid()}`);

    const kept = await insertMedia(real, 0);
    const removed = await insertMedia(real, 1);
    await removeMedia(env.DB, removed, ACTOR);
    const inbox = ulid();
    await env.DB.prepare(
      'INSERT INTO inbox_photos (id, parts, width, height, created_at) VALUES (?, ?, 800, 600, ?)',
    )
      .bind(inbox, '[]', now())
      .run();

    const r = await moveReport(env.DB, new Date('2026-12-05T09:00:00Z'));
    expect(r.madeAt).toBe('2026-12-05T09:00:00.000Z');
    expect(ids(r, 'records')).toEqual(expect.arrayContaining([v, p, d]));
    expect(ids(r, 'grants')).toContain(g);
    expect(ids(r, 'hand-made')).toEqual(expect.arrayContaining([handMade, trashedHandMade]));
    expect(ids(r, 'hand-made')).not.toContain(real);
    expect(ids(r, 'trash')).toEqual(expect.arrayContaining([trashedReal, removed]));
    expect(ids(r, 'trash')).not.toContain(kept);
    expect(ids(r, 'tags')).toEqual(expect.arrayContaining([onlyHandMade, unused]));
    expect(ids(r, 'tags')).not.toContain(usedByReal);
    expect(ids(r, 'categories')).toContain(unusedCat);
    expect(ids(r, 'categories')).not.toContain(realCat);
    expect(ids(r, 'inbox')).toContain(inbox);

    // One row per thing: a hand-made item in the trash says both.
    const both = r.rows.filter((x) => x.id === trashedHandMade);
    expect(both).toHaveLength(1);
    expect(both[0]?.why).toMatch(/Made by hand.*In the trash/);
    // Dates and the item it belongs to.
    const val = r.rows.find((x) => x.id === v);
    expect(val).toMatchObject({ date: '2026-11-30', item: 'A real meteorite', itemId: real });
    expect(val?.name).toBe('123.45 USD');
    expect(val?.created).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // The grant shows the requester's name, never their email address.
    expect(JSON.stringify(r.rows)).not.toContain('requester@example.test');
  });

  it("never lists the privacy suite's planted rows", async () => {
    const sentinel = '01SENTZTESTTESTTESTTEST001';
    await env.DB.prepare(
      `INSERT INTO items (id, slug, title, kind, status, created_at, updated_at)
       VALUES (?, 'sentinel-move-test', 'Sentinel', 'owned', 'draft', ?, ?)`,
    )
      .bind(sentinel, now(), now())
      .run();
    await valuation(sentinel, 'sentinel valuation');
    await tag('sentinel-tag', sentinel);
    const r = await moveReport(env.DB);
    expect(JSON.stringify(r.rows)).not.toContain('01SENT');
    expect(JSON.stringify(r.rows)).not.toContain('sentinel valuation');
  });

  it('only reads', async () => {
    const real = await imported('Read-only check');
    await valuation(real, 'x');
    const before = await allCounts();
    await moveReport(env.DB);
    await moveReport(env.DB);
    expect(await allCounts()).toEqual(before);
  });

  it('knows, for every table in the schema, whether it moves (a new table must be decided)', async () => {
    const r = await moveReport(env.DB);
    expect(r.tables.filter((t) => t.rule === 'unknown').map((t) => t.table)).toEqual([]);
    // D-113 (13): what stays behind.
    for (const t of [
      'permission_requests',
      'message_replies',
      'analytics_daily',
      'security_events',
      'like_dedupe',
      'like_secrets',
    ])
      expect(MOVE_TABLES[t]?.rule, t).toBe('stays');
    for (const t of ['items', 'media', 'categories', 'tags', 'valuations', 'documents', 'settings'])
      expect(MOVE_TABLES[t]?.rule, t).toBe('moves');
    // The search index's storage tables are folded into it.
    expect(r.tables.some((t) => t.table.startsWith('search_index_'))).toBe(false);
  });

  it('as a spreadsheet: a keep-or-drop column first, formula-protected cells', async () => {
    const real = await imported('Spreadsheet item');
    await valuation(real, '=HYPERLINK("http://evil.example")');
    const sheet = moveReportSheet(await moveReport(env.DB));
    expect(sheet[0]).toEqual([...MOVE_CSV_COLUMNS]);
    expect(sheet[0]?.[0]).toBe('Keep or drop');
    expect(sheet.slice(1).every((r) => r[0] === '')).toBe(true);
    const csv = writeCsv(sheet);
    expect(csv).toContain(`'=HYPERLINK`);
    // Round-trips through the importer's reader (the move tool will read it back).
    const back = readCsv(csv);
    expect(back.length).toBe(sheet.length);
  });
});
