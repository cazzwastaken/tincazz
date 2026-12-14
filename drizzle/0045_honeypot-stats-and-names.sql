ALTER TABLE `guild_settings` ADD `honeypot_last_caught_at` integer;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `honeypot_rotation` text DEFAULT 'off' NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `honeypot_renamed_at` integer;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `honeypot_rotation_blocked` integer DEFAULT false NOT NULL;