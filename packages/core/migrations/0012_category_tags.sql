CREATE TABLE `category_tag_suggestions` (
	`category_id` text NOT NULL,
	`tag_name` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`category_id`, `tag_name`),
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE cascade
);
