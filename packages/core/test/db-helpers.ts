/**
 * Test helpers that insert rows directly (bypassing admin flows not built yet).
 *
 * Every write outside a batch waits for the disk (about 45 ms on the owner's
 * PC; 100 in one batch take about the same as one). So a test that needs many
 * rows makes them in one batch: insertManyMedia, copyItem (D-215).
 */
import { env } from 'cloudflare:workers';
import { ulid, randomKey } from '../src/ids.ts';

export const ACTOR = 'owner@example.test';

export async function insertCategory(name: string, slug: string, parentId: string | null = null) {
  const id = ulid();
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare(
      'INSERT INTO categories (id, parent_id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).bind(id, parentId, name, slug, now, now),
    env.DB.prepare(
      'INSERT INTO category_closure (ancestor_id, descendant_id, depth) VALUES (?, ?, 0)',
    ).bind(id, id),
  ]);
  return id;
}

function mediaInsert(id: string, itemId: string, position: number): D1PreparedStatement {
  return env.DB.prepare(
    `INSERT INTO media (id, item_id, position, is_cover, kind, original_key, width, height, created_at)
     VALUES (?, ?, ?, ?, 'image', ?, 800, 600, ?)`,
  ).bind(id, itemId, position, position === 0 ? 1 : 0, randomKey(), new Date().toISOString());
}

export async function insertMedia(itemId: string, position = 0) {
  const id = ulid();
  await mediaInsert(id, itemId, position).run();
  return id;
}

/** `n` photos on an item, positions 0 to n - 1, written in one batch. */
export async function insertManyMedia(itemId: string, n: number): Promise<void> {
  await env.DB.batch(Array.from({ length: n }, (_, i) => mediaInsert(ulid(), itemId, i)));
}

type Row = Record<string, unknown>;

/**
 * `n` more items exactly like this one (its row, categories, tags, photos and
 * their files' records), with their own ids, addresses and keys, written in
 * one batch. Make the first through the admin layer, then copy it. No audit or
 * revision rows are copied.
 */
export async function copyItem(
  id: string,
  n: number,
): Promise<Array<{ id: string; slug: string }>> {
  const read = (sql: string) => env.DB.prepare(sql).bind(id);
  const [item, cats, tags, media, variants] = (
    await env.DB.batch<Row>([
      read('SELECT * FROM items WHERE id = ?'),
      read('SELECT * FROM item_categories WHERE item_id = ?'),
      read('SELECT * FROM item_tags WHERE item_id = ?'),
      read('SELECT * FROM media WHERE item_id = ?'),
      read(
        'SELECT v.* FROM media_variants v JOIN media m ON m.id = v.media_id WHERE m.item_id = ?',
      ),
    ])
  ).map((r) => r.results);
  const original = item?.[0];
  if (!original) throw new Error(`copyItem: no item ${id}`);

  const insert = (table: string, row: Row) =>
    env.DB.prepare(
      `INSERT INTO ${table} (${Object.keys(row).join(', ')})
       VALUES (${Object.keys(row)
         .map(() => '?')
         .join(', ')})`,
    ).bind(...Object.values(row));
  const made: Array<{ id: string; slug: string }> = [];
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < n; i++) {
    const copy = { id: ulid(), slug: `copy-${ulid().toLowerCase()}` };
    made.push(copy);
    const importKey = original['import_key'] === null ? null : `copy:${copy.id}`;
    statements.push(insert('items', { ...original, ...copy, import_key: importKey }));
    for (const c of cats ?? [])
      statements.push(insert('item_categories', { ...c, item_id: copy.id }));
    for (const t of tags ?? []) statements.push(insert('item_tags', { ...t, item_id: copy.id }));
    for (const m of media ?? []) {
      const mediaId = ulid();
      statements.push(
        insert('media', { ...m, id: mediaId, item_id: copy.id, original_key: randomKey() }),
      );
      for (const v of (variants ?? []).filter((x) => x['media_id'] === m['id']))
        statements.push(insert('media_variants', { ...v, key: randomKey(), media_id: mediaId }));
    }
  }
  if (statements.length > 0) await env.DB.batch(statements);
  return made;
}

export async function count(table: string, where = '1', ...binds: unknown[]): Promise<number> {
  const row = await env.DB.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)
    .bind(...binds)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
