CREATE TABLE `message_replies` (
	`id` text PRIMARY KEY NOT NULL,
	`request_id` text NOT NULL,
	`direction` text NOT NULL,
	`at` text NOT NULL,
	`body` text NOT NULL,
	`token_hash` text,
	`message_id` text DEFAULT '' NOT NULL,
	`dropped_attachments` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `permission_requests`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "message_replies_direction_check" CHECK("message_replies"."direction" IN ('out', 'in'))
);
--> statement-breakpoint
CREATE INDEX `message_replies_request_idx` ON `message_replies` (`request_id`,`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `message_replies_token_idx` ON `message_replies` (`token_hash`);--> statement-breakpoint
ALTER TABLE `permission_requests` ADD `last_activity_at` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `permission_requests` ADD `closed_at` text;--> statement-breakpoint
CREATE INDEX `permission_requests_activity_idx` ON `permission_requests` (`last_activity_at`);--> statement-breakpoint
-- Existing messages: the last activity is when they arrived.
UPDATE `permission_requests` SET `last_activity_at` = `received_at` WHERE `last_activity_at` = '';
