ALTER TABLE `guild_settings` ADD `gate_channel_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `gate_role_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `gate_message_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `gate_min_age_days` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `gate_age_action` text DEFAULT 'kick' NOT NULL;