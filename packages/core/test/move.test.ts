/**
 * M7 step 6 (D-129): what the move to production takes out. Test rows (D-56)
 * go wherever they are, real rows stay, the owner's drops go with their
 * children and audit entries, and the marked spreadsheet is read strictly.
 * The statements run here one at a time against a real migrated D1, as the
 * script runs them.
 */
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createItem } from '../src/admin/items.ts';
import { MOVE_CSV_COLUMNS, MOVE_TABLES } from '../src/admin/move-report.ts';
import { FOREIGN_KEYS_SQL, PRIMARY_KEYS_SQL, loadOrder, tableKeys } from '../src/backup/restore.ts';
import {
  MOVING_TABLES,
  SENTINEL_ID_TABLES,
  dropStatements,
  markerCountSql,
  moveLedger,
  parseDropSheet,
  sentinelDeleteStatements,
  settingsLeftBehindStatement,
  suspiciousMarkerSql,
} from '../src/backup/move.ts';
import { writeCsv } from '../src/import/csv.ts';
import { ulid } from '../src/ids.ts';
import { ACTOR, insertCategory, insertMedia } from './db-helpers.ts';

const now = '2026-12-06T00:00:00.000Z';
const run = async (statements: string[]) => {
  for (const s of statements) await env.DB.prepare(s).run();
};
const count = async (sql: string, ...binds: unknown[]) =>
  (
    await env.DB.prepare(sql)
      .bind(...binds)
      .first<{ n: number }>()
  )?.n ?? -1;

async function textColumns(): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const t of MOVING_TABLES) {
    const { results } = await env.DB.prepare(
      `SELECT name, type FROM pragma_table_info('${t}')`,
    ).all<{ name: string; type: string }>();
    out[t] = results.filter((c) => /TEXT|^$/i.test(c.type)).map((c) => c.name);
  }
  return out;
}

async function keys() {
  return tableKeys(
    (
      await env.DB.prepare(FOREIGN_KEYS_SQL).all<{
        tbl: string;
        col: string;
        ref: string;
        nn: number;
      }>()
    ).results,
    (await env.DB.prepare(PRIMARY_KEYS_SQL).all<{ tbl: string; col: string }>()).results,
  );
}

async function tag(name: string, ...itemIds: string[]) {
  const id = ulid();
  await env.DB.prepare('INSERT INTO tags (id, name, slug, created_at) VALUES (?, ?, ?, ?)')
    .bind(id, name, `${name}-${id}`.toLowerCase(), now)
    .run();
  for (const itemId of itemIds)
    await env.DB.prepare('INSERT INTO item_tags (item_id, tag_id) VALUES (?, ?)')
      .bind(itemId, id)
      .run();
  return id;
}

describe('the move takes out the test rows', () => {
  it('every planted row and its children go; real rows stay; nothing marked is left', async () => {
    // Real content.
    const real = await createItem(env.DB, { title: 'Campo del Cielo' }, ACTOR);
    const realMedia = await insertMedia(real.id);
    const realTag = await tag('iron', real.id);
    const realCat = await insertCategory('Meteorites', `meteorites-${ulid()}`);
    await env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)')
      .bind(real.id, realCat)
      .run();
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('site_name', 'Treasures', ?)",
    )
      .bind(now)
      .run();

    // Test rows shaped like tests/leak/sentinels.sql: own IDs, markers in
    // text, links to real rows, a setting and a hashtag rule of their own.
    const sentItem = '01SENTD0000000000000000099';
    await env.DB.prepare(
      `INSERT INTO items (id, slug, kind, status, title, description, created_at, updated_at)
       VALUES (?, 'sentinel-sql-x', 'owned', 'draft', 'SENTINEL-SQL-X', 'SENTINEL-SQL-X-DESCRIPTION', ?, ?)`,
    )
      .bind(sentItem, now, now)
      .run();
    await env.DB.prepare(
      `INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height, created_at)
       VALUES ('01SENTM0000000000000000099', ?, 0, 1, 'image', '0sentkey000000000000000099', 10, 10, ?)`,
    )
      .bind(sentItem, now)
      .run();
    await env.DB.prepare('INSERT INTO item_tags (item_id, tag_id) VALUES (?, ?)')
      .bind(sentItem, realTag)
      .run();
    await env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)')
      .bind(sentItem, realCat)
      .run();
    await env.DB.prepare(
      `INSERT INTO audit_log (id, at, actor_email, action, target_type, target_id, details)
       VALUES (?, ?, 'owner@example.test', 'item.purge', 'item', ?, '{}')`,
    )
      .bind(ulid(), now, sentItem)
      .run();
    await env.DB.prepare(
      "INSERT INTO settings (key, value, updated_at) VALUES ('sentinel_admin_setting', 'SENTINEL-SQL-SETTING', ?)",
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT INTO hashtag_rules (hashtag, category_id, tag_name, created_at, updated_at)
       VALUES ('sentinelsqlhashtag', NULL, 'SENTINEL-SQL-RULE-TAG', ?, ?)`,
    )
      .bind(now, now)
      .run();

    const text = await textColumns();
    for (const t of SENTINEL_ID_TABLES)
      expect(await count(suspiciousMarkerSql(t, text[t] ?? []))).toBe(0);
    const k = await keys();
    await run(sentinelDeleteStatements(loadOrder(MOVING_TABLES.slice(), k.foreignKeys), text));

    for (const t of MOVING_TABLES) expect(await count(markerCountSql(t, text[t] ?? []))).toBe(0);
    expect(await count('SELECT count(*) AS n FROM items WHERE id = ?', real.id)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM media WHERE id = ?', realMedia)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM item_tags WHERE tag_id = ?', realTag)).toBe(1);
    expect(
      await count('SELECT count(*) AS n FROM item_categories WHERE category_id = ?', realCat),
    ).toBe(1);
    expect(await count("SELECT count(*) AS n FROM settings WHERE key = 'site_name'")).toBe(1);
    expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toHaveLength(0);
  });

  it('stops for real content that mentions a marker instead of deleting it', async () => {
    const item = await createItem(env.DB, { title: 'A real one' }, ACTOR);
    await env.DB.prepare(
      "UPDATE items SET description = 'pasted SENTINEL-SQL by mistake' WHERE id = ?",
    )
      .bind(item.id)
      .run();
    const text = await textColumns();
    expect(await count(suspiciousMarkerSql('items', text['items'] ?? []))).toBe(1);
    await env.DB.prepare('DELETE FROM items WHERE id = ?').bind(item.id).run();
  });

  it("leaves staging's own settings behind, and only those", async () => {
    for (const key of ['messages_seen_through', 'rebuild_public_files', 'watermark_text'])
      await env.DB.prepare(
        'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
      )
        .bind(key, 'x', now)
        .run();
    await run([settingsLeftBehindStatement()]);
    const { results } = await env.DB.prepare(
      "SELECT key FROM settings WHERE key IN ('messages_seen_through', 'rebuild_public_files', 'watermark_text')",
    ).all<{ key: string }>();
    expect(results.map((r) => r.key)).toEqual(['watermark_text']);
  });

  it('every table the move reads is one the report says moves', () => {
    for (const t of MOVING_TABLES) expect(MOVE_TABLES[t]?.rule).toBe('moves');
    for (const t of [
      'permission_requests',
      'message_replies',
      'analytics_daily',
      'security_events',
      'like_secrets',
    ])
      expect(MOVING_TABLES).not.toContain(t);
  });
});

describe("the owner's drops", () => {
  it('go with their children and audit entries; kept rows stay', async () => {
    const kept = await createItem(env.DB, { title: 'Kept' }, ACTOR);
    const test = await createItem(env.DB, { title: 'iPhone test item' }, ACTOR);
    await insertMedia(test.id);
    const val = ulid();
    await env.DB.prepare(
      `INSERT INTO valuations (id, item_id, date, value_cents, currency, source, note, created_at)
       VALUES (?, ?, '2026-12-01', 100, 'USD', '', 'test', ?)`,
    )
      .bind(val, kept.id, now)
      .run();
    const testTag = await tag('scratch', test.id);
    const keptTag = await tag('stone', kept.id, test.id);
    const parent = await insertCategory('Test room', `room-${ulid()}`);
    const child = await insertCategory('Test shelf', `shelf-${ulid()}`, parent);
    await env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)')
      .bind(test.id, child)
      .run();
    expect(
      await count('SELECT count(*) AS n FROM audit_log WHERE target_id = ?', test.id),
    ).toBeGreaterThan(0);

    const drops = [
      { table: 'categories', id: parent, kind: 'category' },
      { table: 'categories', id: child, kind: 'category' },
      { table: 'tags', id: testTag, kind: 'tag' },
      { table: 'items', id: test.id, kind: 'item' },
      { table: 'valuations', id: val, kind: 'valuation' },
    ];
    // The parent is listed first; depth puts the child first.
    await run(
      dropStatements(
        drops,
        new Map([
          [parent, 0],
          [child, 1],
        ]),
      ),
    );

    for (const d of drops)
      expect(await count(`SELECT count(*) AS n FROM ${d.table} WHERE id = ?`, d.id)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM media WHERE item_id = ?', test.id)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM audit_log WHERE target_id = ?', test.id)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM items WHERE id = ?', kept.id)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM item_tags WHERE tag_id = ?', keptTag)).toBe(1);
    expect((await env.DB.prepare('PRAGMA foreign_key_check').all()).results).toHaveLength(0);
  });

  it('a category a kept item still uses is refused, not emptied', async () => {
    const kept = await createItem(env.DB, { title: 'Still filed' }, ACTOR);
    const cat = await insertCategory('In use', `in-use-${ulid()}`);
    await env.DB.prepare('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)')
      .bind(kept.id, cat)
      .run();
    await expect(
      run(dropStatements([{ table: 'categories', id: cat, kind: 'category' }])),
    ).rejects.toThrow();
    expect(
      await count('SELECT count(*) AS n FROM item_categories WHERE category_id = ?', cat),
    ).toBe(1);
  });

  it('only known tables and real IDs become SQL', () => {
    expect(() => dropStatements([{ table: 'settings', id: ulid(), kind: 'x' }])).toThrow();
    expect(() =>
      dropStatements([{ table: 'items', id: "x'; DROP TABLE items; --", kind: 'item' }]),
    ).toThrow();
  });
});

describe('the marked spreadsheet', () => {
  const sheet = (rows: string[][]) => writeCsv([[...MOVE_CSV_COLUMNS], ...rows]);
  const row = (decision: string, kind: string, id: string) => [
    decision,
    'Section',
    kind,
    id,
    '',
    '',
    '',
    '',
    '',
    '',
    '',
  ];

  it('reads drop, keep and blank (= keep), in any case and spacing', () => {
    const [a, b, c] = [ulid(), ulid(), ulid()];
    const s = parseDropSheet(
      sheet([row(' Drop ', 'item', a), row('KEEP', 'tag', b), row('', 'inbox photo', c)]),
    );
    expect(s.drops).toEqual([{ table: 'items', id: a, kind: 'item' }]);
    expect(s.keeps).toEqual([{ table: 'tags', id: b, kind: 'tag' }]);
    expect(s.blank).toEqual([{ table: 'inbox_photos', id: c, kind: 'inbox photo' }]);
  });

  it('refuses anything it could misread', () => {
    const id = ulid();
    expect(() => parseDropSheet(sheet([row('dorp', 'item', id)]))).toThrow(/keep.*drop/);
    expect(() => parseDropSheet(sheet([row('drop', 'gadget', id)]))).toThrow(/unknown kind/);
    expect(() => parseDropSheet(sheet([row('drop', 'item', 'not-an-id')]))).toThrow(/not an ID/);
    expect(() => parseDropSheet(sheet([row('drop', 'item', id), row('keep', 'item', id)]))).toThrow(
      /both/,
    );
    expect(() =>
      parseDropSheet(
        writeCsv([
          ['Name', 'ID'],
          ['x', id],
        ]),
      ),
    ).toThrow(/spreadsheet/);
  });

  it('every kind the report lists has a table', async () => {
    const { KIND_TABLE } = await import('../src/backup/move.ts');
    for (const kind of [
      'valuation',
      'provenance',
      'document',
      'grant',
      'item',
      'tag',
      'category',
      'inbox photo',
      'photo',
      'video',
    ])
      expect(MOVING_TABLES).toContain(KIND_TABLE[kind]);
  });
});

describe('the ledger', () => {
  it('accounts for every row: staging = test rows + left behind + dropped + moving', () => {
    const [r] = moveLedger(
      {
        loaded: { items: 10 },
        afterTestRows: { items: 8 },
        afterSettings: { items: 8 },
        afterDrops: { items: 7 },
      },
      ['items'],
    );
    expect(r).toEqual({
      table: 'items',
      staging: 10,
      testRows: 2,
      leftBehind: 0,
      dropped: 1,
      moving: 7,
    });
  });
});
