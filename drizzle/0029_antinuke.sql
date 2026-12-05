CREATE TABLE `antinuke_quarantine_roles` (
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role_id` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `user_id`, `role_id`)
);
--> statement-breakpoint
CREATE TABLE `antinuke_quarantines` (
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `user_id`)
);
--> statement-breakpoint
CREATE TABLE `antinuke_trusted` (
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `user_id`)
);
--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `antinuke_enabled` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `antinuke_threshold` integer DEFAULT 5 NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `antinuke_window_seconds` integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `antinuke_mode` text DEFAULT 'quarantine' NOT NULL;