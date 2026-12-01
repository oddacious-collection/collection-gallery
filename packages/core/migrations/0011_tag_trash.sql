CREATE TABLE `tag_redirects` (
	`old_slug` text PRIMARY KEY NOT NULL,
	`tag_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`tag_id`) REFERENCES `tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `tags` ADD `deleted_at` text;