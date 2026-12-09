CREATE TABLE `ai_usage` (
	`day` text PRIMARY KEY NOT NULL,
	`count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tag_guide` (
	`name` text PRIMARY KEY NOT NULL,
	`grp` text NOT NULL,
	`meaning` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "tag_guide_grp_check" CHECK("tag_guide"."grp" IN ('kind', 'flavour', 'theme', 'class')),
	CONSTRAINT "tag_guide_meaning_check" CHECK(length("tag_guide"."meaning") <= 200)
);
