CREATE TABLE `moderation_case_edits` (
	`guild_id` text NOT NULL,
	`case_id` integer NOT NULL,
	`edit` integer NOT NULL,
	`actor_id` text NOT NULL,
	`reason` text NOT NULL,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `case_id`, `edit`)
);
--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `join_logs` integer DEFAULT false NOT NULL;