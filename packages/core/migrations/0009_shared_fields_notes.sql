-- M3 step 2: shared custom fields (D-79), retired fields (D-78), several
-- values per text field (D-79) and private notes on items (D-87).
--
-- Hand-written. D1 enforces foreign keys inside the migration's transaction
-- (a foreign_keys PRAGMA has no effect, as in 0004/0006), and dropping
-- field_definitions would cascade into item_field_values. So both tables are
-- first copied into plain tables with no foreign keys, dropped dependent
-- first, rebuilt, and refilled. Every row is kept:
-- - each field keeps its id, key, label, type, options and visibility;
-- - its old category becomes that category's pick (category_fields);
-- - each value becomes position 0 of its field.
-- Keys were unique per category and are now unique overall: a repeated key
-- gets the field's id appended (none exist today: staging holds only the
-- leak suite's one test field).
CREATE TABLE `_m9_fields` AS SELECT `id`, `category_id`, `key`, `label`, `type`, `options`, `visibility`, `position` FROM `field_definitions`;--> statement-breakpoint
CREATE TABLE `_m9_values` AS SELECT `item_id`, `field_id`, `value` FROM `item_field_values`;--> statement-breakpoint
DROP TABLE `item_field_values`;--> statement-breakpoint
DROP TABLE `field_definitions`;--> statement-breakpoint
CREATE TABLE `field_definitions` (
	`id` text PRIMARY KEY NOT NULL,
	`key` text NOT NULL,
	`label` text NOT NULL,
	`type` text NOT NULL,
	`options` text,
	`visibility` text DEFAULT 'admin' NOT NULL,
	`multiple` integer DEFAULT false NOT NULL,
	`retired_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "field_definitions_type_check" CHECK("field_definitions"."type" IN ('text', 'long_text', 'number', 'date', 'bool', 'select', 'url')),
	CONSTRAINT "field_definitions_visibility_check" CHECK("field_definitions"."visibility" IN ('public', 'admin')),
	CONSTRAINT "field_definitions_multiple_check" CHECK("field_definitions"."multiple" = 0 OR "field_definitions"."type" = 'text')
);
--> statement-breakpoint
INSERT INTO `field_definitions` (`id`, `key`, `label`, `type`, `options`, `visibility`, `multiple`, `retired_at`, `created_at`, `updated_at`)
SELECT f.`id`,
	CASE WHEN EXISTS (SELECT 1 FROM `_m9_fields` g WHERE g.`key` = f.`key` AND g.`id` < f.`id`) THEN f.`key` || '-' || lower(f.`id`) ELSE f.`key` END,
	f.`label`, f.`type`, f.`options`, f.`visibility`, 0, NULL,
	strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM `_m9_fields` f;--> statement-breakpoint
CREATE UNIQUE INDEX `field_definitions_key_unique` ON `field_definitions` (`key`);--> statement-breakpoint
CREATE TABLE `category_fields` (
	`category_id` text NOT NULL,
	`field_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`category_id`, `field_id`),
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `field_definitions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `category_fields` (`category_id`, `field_id`, `position`) SELECT `category_id`, `id`, `position` FROM `_m9_fields`;--> statement-breakpoint
CREATE INDEX `category_fields_field_idx` ON `category_fields` (`field_id`);--> statement-breakpoint
CREATE TABLE `item_field_values` (
	`item_id` text NOT NULL,
	`field_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`value` text NOT NULL,
	PRIMARY KEY(`item_id`, `field_id`, `position`),
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`field_id`) REFERENCES `field_definitions`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
INSERT INTO `item_field_values` (`item_id`, `field_id`, `position`, `value`) SELECT `item_id`, `field_id`, 0, `value` FROM `_m9_values`;--> statement-breakpoint
CREATE INDEX `item_field_values_field_idx` ON `item_field_values` (`field_id`,`value`);--> statement-breakpoint
DROP TABLE `_m9_values`;--> statement-breakpoint
DROP TABLE `_m9_fields`;--> statement-breakpoint
ALTER TABLE `items` ADD `notes` text DEFAULT '' NOT NULL;
