/**
 * The public change counter's triggers (Train 8 lane A1, migration 0026).
 *
 * INV-1 now rests on the counter moving whenever anything a cached public
 * answer shows changes. These tests are its CI guards:
 * 1. every write to every listed table bumps the counter (and edits to items
 *    that are, and stay, non-public don't);
 * 2. the tables with triggers are exactly the tables the public data-access
 *    layer reads, computed from its source, so a new public table without a
 *    trigger fails here;
 * 3. numbers only move forward, even with the row gone.
 */
import { env } from 'cloudflare:workers';
import { getTableName, is } from 'drizzle-orm';
import { SQLiteTable } from 'drizzle-orm/sqlite-core';
import { beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/db/schema.ts';
import { randomKey, ulid } from '../src/ids.ts';
import { PUBLIC_VERSION_TABLES, publicVersionTriggerNames } from '../src/public/public-version.ts';

const DB = env.DB;
const now = () => new Date().toISOString();

async function version(): Promise<bigint> {
  const row = await DB.prepare('SELECT version FROM public_version WHERE id = 1').first<{
    version: number;
  }>();
  if (!row) throw new Error('no public_version row');
  return BigInt(row.version);
}

async function bumps(...statements: D1PreparedStatement[]): Promise<boolean> {
  const before = await version();
  await DB.batch(statements);
  const after = await version();
  expect(after >= before).toBe(true);
  return after > before;
}

function pick<T>(cases: Record<string, T>, name: string): T {
  const c = cases[name];
  if (c === undefined) throw new Error(`no case for ${name}`);
  return c;
}

const q = (sql: string, ...binds: unknown[]) => DB.prepare(sql).bind(...binds);

async function makeItem(status: 'public' | 'draft' | 'private', kind = 'owned') {
  const id = ulid();
  const t = now();
  await q(
    'INSERT INTO items (id, slug, kind, status, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    id,
    `i-${id.toLowerCase()}`,
    kind,
    status,
    'An item',
    t,
    t,
  ).run();
  return id;
}

async function makeMedia(itemId: string) {
  const id = ulid();
  await q(
    `INSERT INTO media (id, item_id, position, kind, original_key, width, height, created_at)
     VALUES (?, ?, 0, 'image', ?, 800, 600, ?)`,
    id,
    itemId,
    randomKey(),
    now(),
  ).run();
  return id;
}

async function makeCategory() {
  const id = ulid();
  const t = now();
  await q(
    'INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    id,
    'Cat',
    `c-${id.toLowerCase()}`,
    t,
    t,
  ).run();
  return id;
}

async function makeTag() {
  const id = ulid();
  await q(
    'INSERT INTO tags (id, name, slug, created_at) VALUES (?, ?, ?, ?)',
    id,
    'tag',
    `t-${id.toLowerCase()}`,
    now(),
  ).run();
  return id;
}

async function makeField() {
  const id = ulid();
  const t = now();
  await q(
    `INSERT INTO field_definitions (id, key, label, type, visibility, created_at, updated_at)
     VALUES (?, ?, 'Field', 'text', 'public', ?, ?)`,
    id,
    `f_${id.toLowerCase()}`,
    t,
    t,
  ).run();
  return id;
}

/** Insert, update and delete statements for one table, given a parent item (where it has one). */
interface TableCase {
  insert(itemId: string): Promise<D1PreparedStatement[]>;
  update: D1PreparedStatement[];
  delete: D1PreparedStatement[];
}

/** Builds statements for a row tied to `itemId`; `ctx` keeps what update/delete need. */
type ItemChild = (itemId: string) => Promise<{
  insert: D1PreparedStatement[];
  update: D1PreparedStatement[];
  delete: D1PreparedStatement[];
}>;

const ITEM_CHILDREN: Record<string, ItemChild> = {
  media: async (itemId) => {
    const id = ulid();
    return {
      insert: [
        q(
          `INSERT INTO media (id, item_id, position, kind, original_key, width, height, created_at)
           VALUES (?, ?, 1, 'image', ?, 800, 600, ?)`,
          id,
          itemId,
          randomKey(),
          now(),
        ),
      ],
      update: [q("UPDATE media SET alt_text = 'changed' WHERE id = ?", id)],
      delete: [q('DELETE FROM media WHERE id = ?', id)],
    };
  },
  media_variants: async (itemId) => {
    const mediaId = await makeMedia(itemId);
    const key = randomKey();
    return {
      insert: [
        q(
          `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
           VALUES (?, ?, 'image', 800, 600, 'image/webp', 1000)`,
          key,
          mediaId,
        ),
      ],
      update: [q('UPDATE media_variants SET bytes = 2000 WHERE key = ?', key)],
      delete: [q('DELETE FROM media_variants WHERE key = ?', key)],
    };
  },
  item_categories: async (itemId) => {
    const cat = await makeCategory();
    const other = await makeCategory();
    return {
      insert: [q('INSERT INTO item_categories (item_id, category_id) VALUES (?, ?)', itemId, cat)],
      update: [
        q(
          'UPDATE item_categories SET category_id = ? WHERE item_id = ? AND category_id = ?',
          other,
          itemId,
          cat,
        ),
      ],
      delete: [q('DELETE FROM item_categories WHERE item_id = ?', itemId)],
    };
  },
  item_tags: async (itemId) => {
    const tag = await makeTag();
    const other = await makeTag();
    return {
      insert: [q('INSERT INTO item_tags (item_id, tag_id) VALUES (?, ?)', itemId, tag)],
      update: [
        q('UPDATE item_tags SET tag_id = ? WHERE item_id = ? AND tag_id = ?', other, itemId, tag),
      ],
      delete: [q('DELETE FROM item_tags WHERE item_id = ?', itemId)],
    };
  },
  item_field_values: async (itemId) => {
    const field = await makeField();
    return {
      insert: [
        q(
          'INSERT INTO item_field_values (item_id, field_id, position, value) VALUES (?, ?, 0, ?)',
          itemId,
          field,
          'a',
        ),
      ],
      update: [
        q(
          "UPDATE item_field_values SET value = 'b' WHERE item_id = ? AND field_id = ?",
          itemId,
          field,
        ),
      ],
      delete: [q('DELETE FROM item_field_values WHERE item_id = ?', itemId)],
    };
  },
  slug_redirects: async (itemId) => {
    const old = `old-${ulid().toLowerCase()}`;
    return {
      insert: [
        q(
          'INSERT INTO slug_redirects (old_slug, item_id, created_at) VALUES (?, ?, ?)',
          old,
          itemId,
          now(),
        ),
      ],
      update: [q("UPDATE slug_redirects SET created_at = 'x' WHERE old_slug = ?", old)],
      delete: [q('DELETE FROM slug_redirects WHERE old_slug = ?', old)],
    };
  },
};

/** Tables that bump on every write, whatever the row. */
const ALWAYS: Record<string, () => Promise<TableCase>> = {
  categories: async () => {
    const id = ulid();
    const t = now();
    return {
      insert: async () => [
        q(
          'INSERT INTO categories (id, name, slug, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
          id,
          'C',
          `c-${id.toLowerCase()}`,
          t,
          t,
        ),
      ],
      update: [q("UPDATE categories SET description = 'x' WHERE id = ?", id)],
      delete: [q('DELETE FROM categories WHERE id = ?', id)],
    };
  },
  category_closure: async () => {
    const a = await makeCategory();
    const b = await makeCategory();
    return {
      insert: async () => [
        q(
          'INSERT INTO category_closure (ancestor_id, descendant_id, depth) VALUES (?, ?, 1)',
          a,
          b,
        ),
      ],
      update: [
        q(
          'UPDATE category_closure SET depth = 2 WHERE ancestor_id = ? AND descendant_id = ?',
          a,
          b,
        ),
      ],
      delete: [q('DELETE FROM category_closure WHERE ancestor_id = ? AND descendant_id = ?', a, b)],
    };
  },
  category_fields: async () => {
    const c = await makeCategory();
    const f = await makeField();
    return {
      insert: async () => [
        q('INSERT INTO category_fields (category_id, field_id) VALUES (?, ?)', c, f),
      ],
      update: [q('UPDATE category_fields SET position = 3 WHERE category_id = ?', c)],
      delete: [q('DELETE FROM category_fields WHERE category_id = ?', c)],
    };
  },
  field_definitions: async () => {
    const id = ulid();
    const t = now();
    return {
      insert: async () => [
        q(
          `INSERT INTO field_definitions (id, key, label, type, created_at, updated_at)
           VALUES (?, ?, 'F', 'text', ?, ?)`,
          id,
          `k_${id.toLowerCase()}`,
          t,
          t,
        ),
      ],
      update: [q("UPDATE field_definitions SET label = 'G' WHERE id = ?", id)],
      delete: [q('DELETE FROM field_definitions WHERE id = ?', id)],
    };
  },
  tags: async () => {
    const id = ulid();
    return {
      insert: async () => [
        q(
          'INSERT INTO tags (id, name, slug, created_at) VALUES (?, ?, ?, ?)',
          id,
          'x',
          `t-${id.toLowerCase()}`,
          now(),
        ),
      ],
      update: [q("UPDATE tags SET name = 'y' WHERE id = ?", id)],
      delete: [q('DELETE FROM tags WHERE id = ?', id)],
    };
  },
  tag_redirects: async () => {
    const tag = await makeTag();
    const old = `old-${ulid().toLowerCase()}`;
    return {
      insert: async () => [
        q(
          'INSERT INTO tag_redirects (old_slug, tag_id, created_at) VALUES (?, ?, ?)',
          old,
          tag,
          now(),
        ),
      ],
      update: [q("UPDATE tag_redirects SET created_at = 'x' WHERE old_slug = ?", old)],
      delete: [q('DELETE FROM tag_redirects WHERE old_slug = ?', old)],
    };
  },
  site_pages: async () => {
    const slug = `p-${ulid().toLowerCase()}`;
    return {
      insert: async () => [
        q(
          'INSERT INTO site_pages (slug, title, body, updated_at) VALUES (?, ?, ?, ?)',
          slug,
          'T',
          'B',
          now(),
        ),
      ],
      update: [q("UPDATE site_pages SET body = 'C' WHERE slug = ?", slug)],
      delete: [q('DELETE FROM site_pages WHERE slug = ?', slug)],
    };
  },
  settings: async () => {
    const key = `k-${ulid().toLowerCase()}`;
    return {
      insert: async () => [
        q('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)', key, 'v', now()),
      ],
      update: [q("UPDATE settings SET value = 'w' WHERE key = ?", key)],
      delete: [q('DELETE FROM settings WHERE key = ?', key)],
    };
  },
};

/** The tables with triggers: migration 0026's, and 0029's `public_pages` (its own test below). */
const TRIGGERED = [
  'items',
  'public_pages',
  ...Object.keys(ITEM_CHILDREN),
  ...Object.keys(ALWAYS),
].sort();

describe('public change counter: every write bumps it', () => {
  it('starts from a number at least the migration time in milliseconds', async () => {
    const v = await version();
    expect(v > BigInt(Date.UTC(2026, 0, 1))).toBe(true);
  });

  describe.each(Object.keys(ALWAYS))('%s', (table) => {
    it('insert, update and delete each bump', async () => {
      const c = await pick(ALWAYS, table)();
      expect(await bumps(...(await c.insert('')))).toBe(true);
      expect(await bumps(...c.update)).toBe(true);
      expect(await bumps(...c.delete)).toBe(true);
    });
  });

  describe.each(Object.keys(ITEM_CHILDREN))('%s', (table) => {
    it('of a public item: insert, update and delete each bump', async () => {
      const item = await makeItem('public');
      const c = await pick(ITEM_CHILDREN, table)(item);
      expect(await bumps(...c.insert)).toBe(true);
      expect(await bumps(...c.update)).toBe(true);
      expect(await bumps(...c.delete)).toBe(true);
    });

    it.each([
      ['draft', 'owned'],
      ['private', 'owned'],
      ['draft', 'wishlist'],
    ] as const)('of a %s %s item: no bump', async (status, kind) => {
      const item = await makeItem(status, kind);
      const c = await pick(ITEM_CHILDREN, table)(item);
      expect(await bumps(...c.insert)).toBe(false);
      expect(await bumps(...c.update)).toBe(false);
      expect(await bumps(...c.delete)).toBe(false);
    });

    it('of a trashed public item: no bump', async () => {
      const item = await makeItem('public');
      await q('UPDATE items SET deleted_at = ? WHERE id = ?', now(), item).run();
      const c = await pick(ITEM_CHILDREN, table)(item);
      expect(await bumps(...c.insert)).toBe(false);
      expect(await bumps(...c.delete)).toBe(false);
    });
  });

  it('public_pages (D-219): only a new, changed or removed date bumps', async () => {
    const path = `/item/x-${ulid().toLowerCase()}`;
    const add = 'INSERT INTO public_pages (path, fingerprint, changed_at) VALUES (?, ?, ?)';
    expect(await bumps(q(add, path, '1:a', null))).toBe(false);
    // What isn't public (the fingerprint, who was told) moves nothing.
    expect(
      await bumps(
        q("UPDATE public_pages SET fingerprint = '1:b', pending = 1 WHERE path = ?", path),
      ),
    ).toBe(false);
    expect(
      await bumps(q('UPDATE public_pages SET changed_at = ? WHERE path = ?', now(), path)),
    ).toBe(true);
    expect(await bumps(q('DELETE FROM public_pages WHERE path = ?', path))).toBe(true);
    expect(await bumps(q(add, path, '1:a', now()))).toBe(true);
    expect(await bumps(q('UPDATE public_pages SET changed_at = NULL WHERE path = ?', path))).toBe(
      true,
    );
    expect(await bumps(q('DELETE FROM public_pages WHERE path = ?', path))).toBe(false);
  });

  it('media_variants: moving a file between a draft and a public photo bumps', async () => {
    const draftMedia = await makeMedia(await makeItem('draft'));
    const publicMedia = await makeMedia(await makeItem('public'));
    const key = randomKey();
    await q(
      `INSERT INTO media_variants (key, media_id, role, width, height, format, bytes)
       VALUES (?, ?, 'image', 1, 1, 'image/webp', 1)`,
      key,
      draftMedia,
    ).run();
    expect(
      await bumps(q('UPDATE media_variants SET media_id = ? WHERE key = ?', publicMedia, key)),
    ).toBe(true);
    expect(
      await bumps(q('UPDATE media_variants SET media_id = ? WHERE key = ?', draftMedia, key)),
    ).toBe(true);
  });

  it('media: moving a photo from a draft to a public item (and back) bumps', async () => {
    const draft = await makeItem('draft');
    const pub = await makeItem('public');
    const m = await makeMedia(draft);
    expect(await bumps(q('UPDATE media SET item_id = ? WHERE id = ?', pub, m))).toBe(true);
    expect(await bumps(q('UPDATE media SET item_id = ? WHERE id = ?', draft, m))).toBe(true);
  });

  describe('items', () => {
    it('a public item: insert, edit, delete bump', async () => {
      const id = ulid();
      const t = now();
      expect(
        await bumps(
          q(
            "INSERT INTO items (id, slug, status, title, created_at, updated_at) VALUES (?, ?, 'public', 'x', ?, ?)",
            id,
            `s-${id.toLowerCase()}`,
            t,
            t,
          ),
        ),
      ).toBe(true);
      expect(await bumps(q("UPDATE items SET title = 'y' WHERE id = ?", id))).toBe(true);
      expect(await bumps(q('DELETE FROM items WHERE id = ?', id))).toBe(true);
    });

    it('hidden → public and public → hidden bump, every way', async () => {
      const id = await makeItem('draft');
      expect(await bumps(q("UPDATE items SET status = 'public' WHERE id = ?", id))).toBe(true);
      expect(await bumps(q("UPDATE items SET status = 'private' WHERE id = ?", id))).toBe(true);
      expect(await bumps(q("UPDATE items SET status = 'public' WHERE id = ?", id))).toBe(true);
      expect(await bumps(q('UPDATE items SET deleted_at = ? WHERE id = ?', now(), id))).toBe(true);
      expect(await bumps(q('UPDATE items SET deleted_at = NULL WHERE id = ?', id))).toBe(true);
      expect(await bumps(q("UPDATE items SET status = 'draft' WHERE id = ?", id))).toBe(true);
    });

    it('an item that is and stays non-public: no bump', async () => {
      const id = await makeItem('draft');
      expect(await bumps(q("UPDATE items SET title = 'z', notes = 'n' WHERE id = ?", id))).toBe(
        false,
      );
      expect(await bumps(q("UPDATE items SET status = 'private' WHERE id = ?", id))).toBe(false);
      const wish = await makeItem('draft', 'wishlist');
      expect(await bumps(q("UPDATE items SET title = 'w' WHERE id = ?", wish))).toBe(false);
      expect(await bumps(q('DELETE FROM items WHERE id = ?', wish))).toBe(false);
      const trashed = await makeItem('public');
      await q('UPDATE items SET deleted_at = ? WHERE id = ?', now(), trashed).run();
      expect(await bumps(q("UPDATE items SET title = 't' WHERE id = ?", trashed))).toBe(false);
    });

    it('deleting a public item with photos, tags and fields bumps (cascades included)', async () => {
      const id = await makeItem('public');
      await makeMedia(id);
      await q('INSERT INTO item_tags (item_id, tag_id) VALUES (?, ?)', id, await makeTag()).run();
      expect(await bumps(q('DELETE FROM items WHERE id = ?', id))).toBe(true);
    });
  });

  it('numbers only move forward, and a missing row comes back larger', async () => {
    const before = await version();
    await DB.prepare('DELETE FROM public_version').run();
    await q('UPDATE items SET title = title WHERE id = ?', await makeItem('public')).run();
    const after = await version();
    // The row came back (the bump is an upsert) with "now in ms", which is
    // larger than any number issued before at a normal edit rate.
    expect(after > BigInt(Date.now() - 60_000)).toBe(true);
    expect(after >= before).toBe(true);
  });
});

// ------------------------------------------------ guard: trigger list == tables read

/** SQL name of every table in the schema, by its Drizzle export name. */
const SQL_NAME = new Map<string, string>();
for (const [name, value] of Object.entries(schema)) {
  if (is(value, SQLiteTable)) SQL_NAME.set(name, getTableName(value));
}
const ALL_TABLES = new Set([...SQL_NAME.values(), 'search_index']);

/** The public data-access layer's source, and the core modules it imports (one level). */
const PUBLIC_SOURCES = import.meta.glob('../src/public/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;
const CORE_SOURCES = import.meta.glob('../src/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

/** Tables the public layer reads or writes but whose changes never show on a cached public answer. */
const NOT_COUNTED: Record<string, string> = {
  public_version: 'the counter itself (public-version.ts)',
  analytics_daily: 'view/like/visit counts: the like count is served live by /like, never cached',
  like_dedupe: 'likes: live endpoint only',
  like_secrets: 'likes: live endpoint only',
  search_misses: 'analytics writes only',
  security_events: 'limiter and contact refusals: never shown publicly',
  permission_requests: 'the contact form writes them; never shown publicly',
  permission_request_media: 'the contact form writes them; never shown publicly',
  search_index:
    'virtual table (no triggers possible); derived from triggered tables; search is never cached',
};

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
}

/** Tables the given module source reads or writes: Drizzle schema imports and raw SQL names. */
function tablesIn(src: string): Set<string> {
  const code = stripComments(src);
  const found = new Set<string>();
  for (const m of code.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*'\.\.?\/(?:\.\.\/)?db\/schema\.ts'/g,
  )) {
    for (const part of (m[1] ?? '').split(',')) {
      const name = (part.replace(/^\s*type\s+/, '').split(/\s+as\s+/)[0] ?? '').trim();
      const table = SQL_NAME.get(name);
      if (table) found.add(table);
    }
  }
  for (const m of code.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+[`"]?([a-z_][a-z0-9_]*)/g)) {
    if (ALL_TABLES.has(m[1] ?? '')) found.add(m[1] ?? '');
  }
  // A table named in a string and put into SQL indirectly (e.g. analytics'
  // `countText(d1, 'search_misses', …)`). May over-match a plain word that is
  // also a table name: that fails safe (the test asks for a trigger or an
  // exception).
  for (const m of code.matchAll(/['"`]([a-z_][a-z0-9_]*)['"`]/g)) {
    if (ALL_TABLES.has(m[1] ?? '')) found.add(m[1] ?? '');
  }
  return found;
}

function publicLayerTables(): Set<string> {
  const out = new Set<string>();
  const imported = new Set<string>();
  for (const src of Object.values(PUBLIC_SOURCES)) {
    for (const t of tablesIn(src)) out.add(t);
    for (const m of stripComments(src).matchAll(/from\s*'\.\.\/([a-z0-9-]+\.ts)'/g)) {
      imported.add(m[1] ?? '');
    }
  }
  for (const file of imported) {
    const src = CORE_SOURCES[`../src/${file}`];
    if (src) for (const t of tablesIn(src)) out.add(t);
  }
  return out;
}

describe('guard: the triggers cover exactly the tables the public layer reads', () => {
  let triggers: Array<{ name: string; tbl_name: string; sql: string }> = [];
  beforeAll(async () => {
    triggers = (
      await DB.prepare(
        "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'public_version_%'",
      ).all<{ name: string; tbl_name: string; sql: string }>()
    ).results;
  });

  it('finds the public layer source (the guard is really looking)', () => {
    expect(Object.keys(PUBLIC_SOURCES).length).toBeGreaterThan(10);
    expect(publicLayerTables()).toContain('items');
    expect(publicLayerTables()).toContain('media_variants'); // raw SQL only (media.ts)
  });

  it('the tables the public layer reads (computed from the code), minus the listed exceptions, have triggers', () => {
    const read = publicLayerTables();
    const needed = [...read].filter((t) => !(t in NOT_COUNTED)).sort();
    const withTriggers = [...new Set(triggers.map((t) => t.tbl_name))].sort();
    // A new table read by the public layer needs triggers in a migration (or,
    // if its changes never show on a cached answer, a line in NOT_COUNTED).
    expect(withTriggers).toEqual(needed);
    expect(TRIGGERED).toEqual(needed);
    // The list the smoke tests check on staging and production.
    expect([...PUBLIC_VERSION_TABLES]).toEqual(needed);
    expect(triggers.map((t) => t.name).sort()).toEqual(publicVersionTriggerNames().sort());
    // Every exception is still read by the public layer (otherwise drop it).
    for (const t of Object.keys(NOT_COUNTED)) expect(read).toContain(t);
  });

  it('each table has its insert, update and delete trigger, each bumping public_version', () => {
    for (const table of TRIGGERED) {
      for (const [op, verb] of [
        ['ins', 'INSERT'],
        ['upd', 'UPDATE'],
        ['del', 'DELETE'],
      ] as const) {
        const t = triggers.find((x) => x.name === `public_version_${table}_${op}`);
        expect(t, `${table} ${verb}`).toBeDefined();
        expect(t?.tbl_name).toBe(table);
        expect(t?.sql).toContain(`AFTER ${verb} ON`);
        expect(t?.sql).toContain('INSERT INTO public_version');
      }
    }
    expect(triggers.length).toBe(TRIGGERED.length * 3);
  });
});
