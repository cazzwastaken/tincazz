CREATE TABLE `moderation_temp_bans` (
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`case_id` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`next_attempt_at` integer NOT NULL,
	`ban_reason` text,
	PRIMARY KEY(`guild_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX `moderation_temp_bans_next_idx` ON `moderation_temp_bans` (`next_attempt_at`);