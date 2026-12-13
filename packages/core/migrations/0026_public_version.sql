-- Train 8 lane A1: the public change counter (load-assessment rec. 2).
--
-- One row, `public_version.version`, moves forward whenever anything a public
-- page, feed, file, embed or sitemap shows changes. The public Worker keys its
-- cached copies by it (packages/core/src/public/public-version.ts), so a change
-- makes every old copy unreachable at once.
--
-- The triggers below are hand-written: Drizzle doesn't model triggers, so
-- `npm run db:generate` never writes or drops them. But when Drizzle rebuilds a
-- table (its `__new_<table>` copy-and-rename for some column changes), SQLite
-- drops that table's triggers with it. That can't pass unnoticed: the test
-- `public-version-triggers.test.ts` checks, after all migrations, that every
-- table the public layer reads (computed from the code) has its three triggers,
-- and `npm run smoke:staging` / `smoke:production` check the same on the real
-- databases. A migration that rebuilds one of these tables must recreate its
-- triggers (copy them from here).
--
-- Every bump sets max(version + 1, now in milliseconds): numbers only move
-- forward, and after a restore (D1 Time Travel, restore-db.md) the next bump
-- is still a number never used before. restore-db.md adds one manual bump
-- right after a restore, so the restored data is never served under a number
-- that earlier copies used.
--
-- Items and their child rows (photos, files, tags, categories, field values,
-- old addresses) only bump when the item is public before or after the
-- change: editing drafts and private items doesn't empty the public cache.
-- Not counted (never shown on cached public answers): analytics, likes,
-- security events, logs, search memory, limiter tables, the contact form's
-- tables, and the search index (a virtual table, which can't carry triggers;
-- it is derived from tables that do, and search is never cached).
CREATE TABLE `public_version` (
	`id` integer PRIMARY KEY NOT NULL,
	`version` integer NOT NULL,
	CONSTRAINT "public_version_one_row" CHECK("public_version"."id" = 1)
);--> statement-breakpoint
INSERT INTO `public_version` (`id`, `version`) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER));--> statement-breakpoint
CREATE TRIGGER `public_version_items_ins` AFTER INSERT ON `items`
WHEN NEW.status = 'public' AND NEW.kind = 'owned' AND NEW.deleted_at IS NULL
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_items_upd` AFTER UPDATE ON `items`
WHEN (OLD.status = 'public' AND OLD.kind = 'owned' AND OLD.deleted_at IS NULL) OR (NEW.status = 'public' AND NEW.kind = 'owned' AND NEW.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_items_del` AFTER DELETE ON `items`
WHEN OLD.status = 'public' AND OLD.kind = 'owned' AND OLD.deleted_at IS NULL
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_slug_redirects_ins` AFTER INSERT ON `slug_redirects`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_slug_redirects_upd` AFTER UPDATE ON `slug_redirects`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id, NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_slug_redirects_del` AFTER DELETE ON `slug_redirects`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_media_ins` AFTER INSERT ON `media`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_media_upd` AFTER UPDATE ON `media`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id, NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_media_del` AFTER DELETE ON `media`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_media_variants_ins` AFTER INSERT ON `media_variants`
WHEN EXISTS (SELECT 1 FROM media m JOIN items i ON i.id = m.item_id WHERE m.id IN (NEW.media_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_media_variants_upd` AFTER UPDATE ON `media_variants`
WHEN EXISTS (SELECT 1 FROM media m JOIN items i ON i.id = m.item_id WHERE m.id IN (OLD.media_id, NEW.media_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_media_variants_del` AFTER DELETE ON `media_variants`
WHEN EXISTS (SELECT 1 FROM media m JOIN items i ON i.id = m.item_id WHERE m.id IN (OLD.media_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_categories_ins` AFTER INSERT ON `item_categories`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_categories_upd` AFTER UPDATE ON `item_categories`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id, NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_categories_del` AFTER DELETE ON `item_categories`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_tags_ins` AFTER INSERT ON `item_tags`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_tags_upd` AFTER UPDATE ON `item_tags`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id, NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_tags_del` AFTER DELETE ON `item_tags`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_field_values_ins` AFTER INSERT ON `item_field_values`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_field_values_upd` AFTER UPDATE ON `item_field_values`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id, NEW.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_item_field_values_del` AFTER DELETE ON `item_field_values`
WHEN EXISTS (SELECT 1 FROM items i WHERE i.id IN (OLD.item_id) AND i.status = 'public' AND i.kind = 'owned' AND i.deleted_at IS NULL)
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_categories_ins` AFTER INSERT ON `categories`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_categories_upd` AFTER UPDATE ON `categories`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_categories_del` AFTER DELETE ON `categories`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_category_closure_ins` AFTER INSERT ON `category_closure`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_category_closure_upd` AFTER UPDATE ON `category_closure`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_category_closure_del` AFTER DELETE ON `category_closure`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_category_fields_ins` AFTER INSERT ON `category_fields`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_category_fields_upd` AFTER UPDATE ON `category_fields`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_category_fields_del` AFTER DELETE ON `category_fields`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_field_definitions_ins` AFTER INSERT ON `field_definitions`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_field_definitions_upd` AFTER UPDATE ON `field_definitions`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_field_definitions_del` AFTER DELETE ON `field_definitions`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_tags_ins` AFTER INSERT ON `tags`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_tags_upd` AFTER UPDATE ON `tags`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_tags_del` AFTER DELETE ON `tags`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_tag_redirects_ins` AFTER INSERT ON `tag_redirects`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_tag_redirects_upd` AFTER UPDATE ON `tag_redirects`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_tag_redirects_del` AFTER DELETE ON `tag_redirects`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_site_pages_ins` AFTER INSERT ON `site_pages`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_site_pages_upd` AFTER UPDATE ON `site_pages`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_site_pages_del` AFTER DELETE ON `site_pages`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_settings_ins` AFTER INSERT ON `settings`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_settings_upd` AFTER UPDATE ON `settings`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_settings_del` AFTER DELETE ON `settings`
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;
