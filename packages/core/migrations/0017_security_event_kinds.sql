-- D-105: security events also record the escalating limits (search, shuffle,
-- like). SQLite can't change a CHECK constraint, so the table is rebuilt with
-- its rows kept. Nothing references security_events, so no foreign-key pause
-- is needed (D1 migrations take no PRAGMA lines).
CREATE TABLE `__new_security_events` (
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
	CONSTRAINT "security_events_kind_check" CHECK("kind" IN ('contact', 'search', 'shuffle', 'like')),
	CONSTRAINT "security_events_result_check" CHECK("result" IN ('sent', 'refused', 'lifted'))
);
--> statement-breakpoint
INSERT INTO `__new_security_events`("id", "at", "kind", "result", "reason", "until", "visitor", "ip", "country", "asn", "as_org", "user_agent", "ray_id", "name", "email", "request_id", "actor") SELECT "id", "at", "kind", "result", "reason", "until", "visitor", "ip", "country", "asn", "as_org", "user_agent", "ray_id", "name", "email", "request_id", "actor" FROM `security_events`;--> statement-breakpoint
DROP TABLE `security_events`;--> statement-breakpoint
ALTER TABLE `__new_security_events` RENAME TO `security_events`;--> statement-breakpoint
CREATE INDEX `security_events_at_idx` ON `security_events` (`at`);--> statement-breakpoint
CREATE INDEX `security_events_visitor_idx` ON `security_events` (`kind`,`visitor`,`at`);