-- M3 step 4: public custom field values in the public search index (PUB-08,
-- D-79). Hand-written, like 0003: an FTS5 table can't gain a column, so it is
-- rebuilt with a `fields` column and refilled. Nothing references it.
--
-- INV-1: `fields` holds only values of PUBLIC, live (not retired) fields that
-- APPLY to the item (one of its categories, or a category above one, picks
-- the field), of only publicly visible items. Yes/no values aren't indexed
-- (a bare "1" or "0" finds nothing useful). Kept in step by
-- admin/search-index.ts, in the same batch as each change.
DROP TABLE `search_index`;--> statement-breakpoint
CREATE VIRTUAL TABLE `search_index` USING fts5(
	item_id UNINDEXED,
	title,
	body,
	tags,
	categories,
	fields,
	tokenize = 'unicode61 remove_diacritics 2',
	prefix = '2 3'
);
--> statement-breakpoint
INSERT INTO `search_index` (item_id, title, body, tags, categories, fields)
SELECT
	i.id,
	i.title,
	i.description,
	coalesce((
		SELECT group_concat(t.name, ' ')
		FROM item_tags it JOIN tags t ON t.id = it.tag_id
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
	), '')
FROM items i
WHERE i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL;
