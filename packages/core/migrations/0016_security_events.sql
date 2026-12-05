CREATE TABLE `security_events` (
	`id` text PRIMARY KEY NOT NULL,
	`at` text NOT NULL,
	`kind` text NOT NULL,
	`result` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`until` text,
	`visitor` text NOT NULL,
	`ip` text NOT NULL,
	`country` text DEFAULT '' NOT NULL,
	`asn` integer,
	`as_org` text DEFAULT '' NOT NULL,
	`user_agent` text DEFAULT '' NOT NULL,
	`ray_id` text DEFAULT '' NOT NULL,
	`name` text DEFAULT '' NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`request_id` text,
	`actor` text DEFAULT '' NOT NULL,
	FOREIGN KEY (`request_id`) REFERENCES `permission_requests`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "security_events_kind_check" CHECK("security_events"."kind" IN ('contact')),
	CONSTRAINT "security_events_result_check" CHECK("security_events"."result" IN ('sent', 'refused', 'lifted'))
);
--> statement-breakpoint
CREATE INDEX `security_events_at_idx` ON `security_events` (`at`);--> statement-breakpoint
CREATE INDEX `security_events_visitor_idx` ON `security_events` (`kind`,`visitor`,`at`);