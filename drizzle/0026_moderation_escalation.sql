CREATE TABLE `moderation_escalation_rules` (
	`guild_id` text NOT NULL,
	`warnings` integer NOT NULL,
	`action` text NOT NULL,
	`duration_ms` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `warnings`)
);
