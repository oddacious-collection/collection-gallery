ALTER TABLE `media` ADD `poster_time_s` real;--> statement-breakpoint
ALTER TABLE `media_uploads` ADD `replaces_media_id` text REFERENCES media(id) ON DELETE cascade;--> statement-breakpoint
ALTER TABLE `media_variants` ADD `watermark_text` text;