-- Train 11 (D-206): an item's public date, items.posted_at, is when it was
-- first published on this site. The Instagram importer used to put the
-- Instagram post's date there, so a draft imported years after the post and
-- published today sorted among decade-old posts. That date now lives in the
-- new admin-only column original_posted_at ("Originally posted"), public code
-- may read only its year (the © year of the credit line).
--
-- A new column only: `items` is not rebuilt, so its public_version triggers
-- (0026) stay. The data step's UPDATE fires them for public items, so every
-- cached public page is refreshed under a new change-counter number.
ALTER TABLE `items` ADD `original_posted_at` text;--> statement-breakpoint
-- Data step, imported items only (import_key IS NOT NULL: hand-made items'
-- posted_at already means "first published here"):
--   * original_posted_at := the old posted_at (the Instagram date), so nothing
--     is lost (INV-2) and the change can be undone from this column,
--   * posted_at := when the item was first made public on this site: its
--     first `item.status` audit entry to "public" (setItemStatus writes one at
--     every status change, the audit log has no retention purge), failing
--     that, its first revision whose snapshot is public, failing that, if it
--     is public now, when it was created. Never public (drafts, and private
--     items never published) -> NULL, and the first publish stamps it.
-- One UPDATE: the right-hand sides read the row as it was, so
-- original_posted_at gets the old posted_at. Idempotent: a row it changes
-- gets a non-NULL original_posted_at and is never matched again, and a row with
-- no posted_at (the owner cleared it) has no date to move and is left alone.
UPDATE `items` SET
  `original_posted_at` = `posted_at`,
  `posted_at` = coalesce(
    (SELECT min(a.at) FROM audit_log a
      WHERE a.target_type = 'item' AND a.target_id = items.id
        AND a.action = 'item.status' AND json_extract(a.details, '$.to') = 'public'),
    (SELECT min(r.created_at) FROM item_revisions r
      WHERE r.item_id = items.id AND json_extract(r.snapshot, '$.item.status') = 'public'),
    CASE WHEN items.status = 'public' THEN items.created_at END
  )
WHERE `import_key` IS NOT NULL AND `original_posted_at` IS NULL AND `posted_at` IS NOT NULL;
