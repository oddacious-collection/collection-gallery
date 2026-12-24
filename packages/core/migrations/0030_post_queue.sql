-- Train 19 (D-222): the posting queue. New tables only: nothing existing is
-- changed, and the Workers from before this migration never read them. All
-- start empty, and nothing is posted until the owner saves a schedule.
--
-- The two triggers at the end are hand-written, as in 0026: Drizzle doesn't
-- model triggers, and a later migration that rebuilds `items`, `audit_log` or
-- `post_queue` drops them with the table and must recreate them
-- (post-queue.test.ts fails otherwise). They are why an item can't be posted
-- unless the owner approved it as it is now, whatever code changes it.
CREATE TABLE `post_queue` (
	`item_id` text PRIMARY KEY NOT NULL,
	`position` integer NOT NULL,
	`approved_by` text NOT NULL,
	`approved_at` text NOT NULL,
	`skipped_at` text,
	`skip_reason` text,
	`skipped_by` text,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "post_queue_reason_check" CHECK(("post_queue"."skipped_at" IS NULL) = ("post_queue"."skip_reason" IS NULL)
        AND ("post_queue"."skip_reason" IS NULL OR "post_queue"."skip_reason" IN ('needs_category', 'needs_media', 'wishlist', 'in_trash', 'changed', 'error')))
);
--> statement-breakpoint
CREATE INDEX `post_queue_order_idx` ON `post_queue` (`position`,`item_id`);--> statement-breakpoint
CREATE TABLE `post_queue_posts` (
	`day` text NOT NULL,
	`slot` integer NOT NULL,
	`item_id` text NOT NULL,
	`posted_at` text NOT NULL,
	PRIMARY KEY(`day`, `slot`)
);
--> statement-breakpoint
CREATE INDEX `post_queue_posts_at_idx` ON `post_queue_posts` (`posted_at`);--> statement-breakpoint
CREATE TABLE `post_queue_state` (
	`id` integer PRIMARY KEY NOT NULL,
	`paused` integer DEFAULT false NOT NULL,
	`per_day` integer NOT NULL,
	`hour` integer NOT NULL,
	`timezone` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "post_queue_state_one_row" CHECK("post_queue_state"."id" = 1),
	CONSTRAINT "post_queue_state_per_day_check" CHECK("post_queue_state"."per_day" BETWEEN 1 AND 10),
	CONSTRAINT "post_queue_state_hour_check" CHECK("post_queue_state"."hour" BETWEEN 0 AND 23)
);--> statement-breakpoint
CREATE TRIGGER `post_queue_not_a_draft` AFTER UPDATE OF `status`, `kind`, `deleted_at` ON `items`
WHEN NEW.status <> 'draft' OR NEW.kind <> 'owned' OR NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM post_queue WHERE item_id = NEW.id;
END;--> statement-breakpoint
-- Every admin change writes its audit entry in the same transaction (SEC-13),
-- so the entry says who changed what. Left out: the queue's own entries, and
-- the clean-up of photos and files that were taken off the item long before.
-- An entry older than the approval counts for nothing (a restore loads the
-- audit log after the queue).
CREATE TRIGGER `post_queue_changed_by_other` AFTER INSERT ON `audit_log`
WHEN NEW.target_type IN ('item', 'media') AND NEW.action NOT LIKE 'queue.%' AND NEW.action NOT LIKE '%.purge'
BEGIN
  UPDATE post_queue SET skipped_at = NEW.at, skip_reason = 'changed', skipped_by = NEW.actor_email
  WHERE skipped_at IS NULL AND approved_by <> NEW.actor_email AND approved_at <= NEW.at
    AND item_id IN (
      NEW.target_id,
      json_extract(NEW.details, '$.itemId'),
      (SELECT m.item_id FROM media m WHERE m.id = NEW.target_id)
    );
END;
