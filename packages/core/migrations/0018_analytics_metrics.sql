-- M6 step 3 (ANL-01–04, D-106): analytics_daily counts feature use as well as
-- views and likes, with a `detail` column (which filter or sort). SQLite can't
-- change a CHECK constraint or a primary key, so the table is rebuilt with its
-- rows kept (nothing has written to it yet; nothing references it, so no
-- foreign-key pause is needed; D1 migrations take no PRAGMA lines).
-- Plus two small admin-only tables for searches that found nothing and
-- not-found addresses (90 days, never exported).
CREATE TABLE `not_found_paths` (
	`date` text NOT NULL,
	`path` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`date`, `path`)
);
--> statement-breakpoint
CREATE TABLE `search_misses` (
	`date` text NOT NULL,
	`term` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`date`, `term`)
);
--> statement-breakpoint
CREATE TABLE `__new_analytics_daily` (
	`date` text NOT NULL,
	`item_id` text DEFAULT '' NOT NULL,
	`metric` text NOT NULL,
	`detail` text DEFAULT '' NOT NULL,
	`country` text DEFAULT '' NOT NULL,
	`region` text DEFAULT '' NOT NULL,
	`referrer_host` text DEFAULT '' NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`date`, `item_id`, `metric`, `detail`, `country`, `region`, `referrer_host`),
	CONSTRAINT "analytics_daily_metric_check" CHECK("metric" IN ('view', 'like', 'visit', 'surprise', 'another_surprise', 'slideshow', 'filter', 'sort', 'search', 'embed', 'ask_photo', 'photo_request'))
);
--> statement-breakpoint
INSERT INTO `__new_analytics_daily`("date", "item_id", "metric", "country", "region", "referrer_host", "count") SELECT "date", "item_id", "metric", "country", "region", "referrer_host", "count" FROM `analytics_daily`;--> statement-breakpoint
DROP TABLE `analytics_daily`;--> statement-breakpoint
ALTER TABLE `__new_analytics_daily` RENAME TO `analytics_daily`;--> statement-breakpoint
CREATE INDEX `analytics_daily_metric_idx` ON `analytics_daily` (`metric`,`date`);
