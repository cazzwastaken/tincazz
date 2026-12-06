CREATE TABLE `moderation_cases` (
	`guild_id` text NOT NULL,
	`id` integer NOT NULL,
	`interaction_id` text NOT NULL,
	`actor_id` text NOT NULL,
	`target_id` text NOT NULL,
	`action` text NOT NULL,
	`reason` text NOT NULL,
	`status` text NOT NULL,
	`related_case_id` integer,
	`created_at` integer NOT NULL,
	`expires_at` integer,
	PRIMARY KEY(`guild_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `moderation_cases_target_idx` ON `moderation_cases` (`guild_id`,`target_id`,`id`);--> statement-breakpoint
CREATE INDEX `moderation_cases_related_idx` ON `moderation_cases` (`guild_id`,`related_case_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `moderation_cases_interaction_uq` ON `moderation_cases` (`guild_id`,`interaction_id`);--> statement-breakpoint
CREATE TABLE `moderation_channel_locks` (
	`guild_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`overwrite_existed` integer NOT NULL,
	`send_messages` integer,
	`send_messages_in_threads` integer,
	`create_public_threads` integer,
	`create_private_threads` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `channel_id`)
);
--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `config_log_channel_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `message_logs_mode` text DEFAULT 'off' NOT NULL;