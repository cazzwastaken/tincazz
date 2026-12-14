CREATE TABLE `social_actions` (
	`guild_id` text NOT NULL,
	`from_user_id` text NOT NULL,
	`to_user_id` text NOT NULL,
	`action` text NOT NULL,
	`count` integer DEFAULT 0 NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `from_user_id`, `to_user_id`, `action`)
);
--> statement-breakpoint
CREATE INDEX `social_actions_guild_to_idx` ON `social_actions` (`guild_id`,`to_user_id`);