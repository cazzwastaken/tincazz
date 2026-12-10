CREATE TABLE `guild_ai_chat_channels` (
	`guild_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `channel_id`)
);
--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `ai_chat_enabled` integer DEFAULT false NOT NULL;