-- Train 18 (D-219): when each public page's visible content last changed, for
-- the sitemap's dates and for telling search engines (IndexNow). New tables
-- only: nothing existing is touched, and the Workers from before this
-- migration never read them. Both start empty; the admin's hourly job fills
-- them (admin/search-engines.ts).
--
-- The triggers are hand-written, as in 0026: the sitemap shows
-- `changed_at`, so a new date moves the public change counter and the kept
-- sitemap is made again. Nothing else in the table is public, so nothing else
-- moves it.
CREATE TABLE `public_pages` (
	`path` text PRIMARY KEY NOT NULL,
	`fingerprint` text NOT NULL,
	`changed_at` text,
	`pending` integer DEFAULT false NOT NULL,
	`gone` integer DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE `search_engine_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`seen_version` text,
	`told_at` text,
	`told_count` integer,
	`last_result` text,
	`all_told_at` text,
	CONSTRAINT "search_engine_state_one_row" CHECK("search_engine_state"."id" = 1)
);--> statement-breakpoint
CREATE TRIGGER `public_version_public_pages_ins` AFTER INSERT ON `public_pages`
WHEN NEW.changed_at IS NOT NULL
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_public_pages_upd` AFTER UPDATE ON `public_pages`
WHEN OLD.changed_at IS NOT NEW.changed_at OR OLD.path IS NOT NEW.path
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;--> statement-breakpoint
CREATE TRIGGER `public_version_public_pages_del` AFTER DELETE ON `public_pages`
WHEN OLD.changed_at IS NOT NULL
BEGIN
  INSERT INTO public_version (id, version) VALUES (1, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)) ON CONFLICT (id) DO UPDATE SET version = max(public_version.version + 1, excluded.version);
END;
