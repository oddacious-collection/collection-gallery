-- D-102: what a contact message is about, and the exact photos a permission
-- request names. Written by hand: an added column keeps the table in place
-- (Drizzle's generated version rebuilt the table).
ALTER TABLE `permission_requests` ADD `about` text DEFAULT 'message' NOT NULL CONSTRAINT "permission_requests_about_check" CHECK("about" IN ('message', 'photo'));--> statement-breakpoint
UPDATE `permission_requests` SET `about` = 'photo' WHERE `item_id` IS NOT NULL OR `intended_use` <> '' OR `where_used` <> '' OR `credit_line` <> '';--> statement-breakpoint
CREATE TABLE `permission_request_media` (
	`request_id` text NOT NULL,
	`media_id` text NOT NULL,
	`photo_no` integer NOT NULL,
	PRIMARY KEY(`request_id`, `media_id`),
	FOREIGN KEY (`request_id`) REFERENCES `permission_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_id`) REFERENCES `media`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `permission_request_media_media_idx` ON `permission_request_media` (`media_id`);
