/**
 * The public search index (PUB-08): an SQLite FTS5 virtual table, created by
 * the hand-written migrations `0003_search_index.sql` and `0010_search_fields.sql` (Drizzle can't generate
 * virtual tables, so it is deliberately not in schema.ts).
 *
 * INV-1: it holds ONLY public text of ONLY publicly visible items. Rows are
 * rewritten in the same D1 batch as every change that can affect them
 * (admin/search-index.ts), and public search also re-checks visibility by
 * joining `items`, so a row can never surface a non-public item.
 *
 * `item_id` is used only for that join and is never returned publicly.
 */
import { sqliteTable, text } from 'drizzle-orm/sqlite-core';

export const searchIndex = sqliteTable('search_index', {
  itemId: text('item_id').notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  tags: text('tags').notNull(),
  categories: text('categories').notNull(),
  /** D-79: values of public, live fields that apply to the item (0010). */
  fields: text('fields').notNull(),
});

/**
 * The one definition of what an item's search row holds, as plain SQL over
 * `items i` (no parameters). Used by the live updates
 * (admin/search-index.ts) and by the restore's rebuild (backup/restore.ts),
 * so the two can't drift apart. INV-1: callers add the public-visibility
 * condition on `i`; every column here is public text only.
 */
export const SEARCH_ROW_SELECT = `
  i.id,
  i.title,
  i.description,
  coalesce((
    SELECT group_concat(t.name, ' ')
    FROM item_tags it JOIN tags t ON t.id = it.tag_id AND t.deleted_at IS NULL
    WHERE it.item_id = i.id
  ), ''),
  coalesce((
    SELECT group_concat(c.name, ' ')
    FROM categories c
    WHERE c.id IN (
      SELECT cc.ancestor_id
      FROM item_categories ic
      JOIN category_closure cc ON cc.descendant_id = ic.category_id
      WHERE ic.item_id = i.id
    )
  ), ''),
  coalesce((
    SELECT group_concat(v.value, ' ')
    FROM item_field_values v
    JOIN field_definitions f ON f.id = v.field_id
    WHERE v.item_id = i.id
      AND f.visibility = 'public' AND f.retired_at IS NULL AND f.type <> 'bool'
      AND EXISTS (
        SELECT 1
        FROM item_categories ic
        JOIN category_closure cc ON cc.descendant_id = ic.category_id
        JOIN category_fields cf ON cf.category_id = cc.ancestor_id AND cf.field_id = v.field_id
        WHERE ic.item_id = i.id
      )
  ), '')`;

/** The public-visibility condition on `items i` (as in public/catalog.ts). */
export const SEARCH_ROW_VISIBLE = `i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL`;
