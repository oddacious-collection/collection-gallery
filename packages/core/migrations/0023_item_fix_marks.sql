-- Train 1 (admin browsing): "Needs fixing" marks with a private note. Admin-only (INV-1).
CREATE TABLE `item_fix_marks` (
	`item_id` text PRIMARY KEY NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`marked_at` text NOT NULL,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "item_fix_marks_note_check" CHECK(length("item_fix_marks"."note") <= 500)
);
