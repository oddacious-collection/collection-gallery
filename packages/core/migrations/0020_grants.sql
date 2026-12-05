CREATE TABLE `permission_grant_media` (
	`id` text PRIMARY KEY NOT NULL,
	`grant_id` text NOT NULL,
	`media_id` text,
	`photo_no` integer NOT NULL,
	FOREIGN KEY (`grant_id`) REFERENCES `permission_grants`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `permission_grant_media_grant_idx` ON `permission_grant_media` (`grant_id`);--> statement-breakpoint
CREATE INDEX `permission_grant_media_media_idx` ON `permission_grant_media` (`media_id`);--> statement-breakpoint
ALTER TABLE `permission_grants` ADD `where_used` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `permission_grants` ADD `item_title` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `permission_grants` ADD `withdrawn_on` text;--> statement-breakpoint
ALTER TABLE `permission_grants` ADD `withdrawn_note` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `permission_grants` ADD `updated_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
-- Existing grants: remember the item's title, and carry a single photo over
-- to the new list (its number is its place on the item now).
UPDATE `permission_grants` SET
  `item_title` = coalesce((SELECT `title` FROM `items` WHERE `items`.`id` = `permission_grants`.`item_id`), ''),
  `updated_at` = `created_at`;--> statement-breakpoint
INSERT INTO `permission_grant_media` (`id`, `grant_id`, `media_id`, `photo_no`)
  SELECT g.`id`, g.`id`, g.`media_id`,
         coalesce((SELECT m.`position` + 1 FROM `media` m WHERE m.`id` = g.`media_id`), 1)
  FROM `permission_grants` g WHERE g.`media_id` IS NOT NULL;
