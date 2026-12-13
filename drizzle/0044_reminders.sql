CREATE TABLE `reminders` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`user_id` text NOT NULL,
	`text` text NOT NULL,
	`source_url` text,
	`target` text NOT NULL,
	`guild_id` text,
	`channel_id` text,
	`due_at` integer NOT NULL,
	`next_try_at` integer,
	`interval_ms` integer,
	`status` text DEFAULT 'pending' NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`fired_at` integer
);
--> statement-breakpoint
CREATE INDEX `reminders_next_try_idx` ON `reminders` (`next_try_at`);--> statement-breakpoint
CREATE INDEX `reminders_user_status_idx` ON `reminders` (`user_id`,`status`);