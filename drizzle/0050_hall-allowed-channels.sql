CREATE TABLE `guild_hall_allowed_channels` (
	`guild_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `channel_id`)
);
--> statement-breakpoint
DROP TABLE `guild_hall_exempt_channels`;