CREATE TABLE `moderation_appeals` (
	`guild_id` text NOT NULL,
	`case_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`text` text NOT NULL,
	`status` text NOT NULL,
	`channel_id` text,
	`message_id` text,
	`created_at` integer NOT NULL,
	`decided_by` text,
	`decided_at` integer,
	`decision_reason` text,
	`unban_case_id` integer,
	`user_notified` integer,
	PRIMARY KEY(`guild_id`, `case_id`)
);
--> statement-breakpoint
CREATE INDEX `moderation_appeals_status_idx` ON `moderation_appeals` (`guild_id`,`status`);--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `appeals_channel_id` text;