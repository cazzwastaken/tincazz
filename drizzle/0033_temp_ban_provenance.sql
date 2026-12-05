ALTER TABLE `moderation_temp_bans` ADD `provenance` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `moderation_temp_bans` ADD `audit_since` integer;--> statement-breakpoint
ALTER TABLE `moderation_temp_bans` ADD `confirmed_at` integer;--> statement-breakpoint
ALTER TABLE `moderation_temp_bans` ADD `ban_audit_at` integer;--> statement-breakpoint
ALTER TABLE `moderation_temp_bans` ADD `external_audit_at` integer;