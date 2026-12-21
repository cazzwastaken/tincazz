CREATE TABLE `giveaway_blocks` (
	`guild_id` text NOT NULL,
	`kind` text NOT NULL,
	`target_id` text NOT NULL,
	PRIMARY KEY(`guild_id`, `kind`, `target_id`)
);
--> statement-breakpoint
CREATE TABLE `giveaway_entries` (
	`guild_id` text NOT NULL,
	`giveaway_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`entries` integer DEFAULT 1 NOT NULL,
	`entered_at` integer NOT NULL,
	`removed_at` integer,
	PRIMARY KEY(`guild_id`, `giveaway_id`, `user_id`)
);
--> statement-breakpoint
CREATE INDEX `giveaway_entries_user_idx` ON `giveaway_entries` (`guild_id`,`user_id`);--> statement-breakpoint
CREATE TABLE `giveaway_roles` (
	`guild_id` text NOT NULL,
	`giveaway_id` integer NOT NULL,
	`kind` text NOT NULL,
	`role_id` text NOT NULL,
	`bonus` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`guild_id`, `giveaway_id`, `kind`, `role_id`)
);
--> statement-breakpoint
CREATE TABLE `giveaway_winners` (
	`guild_id` text NOT NULL,
	`giveaway_id` integer NOT NULL,
	`user_id` text NOT NULL,
	`round` integer NOT NULL,
	`state` text DEFAULT 'won' NOT NULL,
	`drawn_at` integer NOT NULL,
	`claim_deadline` integer,
	`claimed_at` integer,
	`replaced_at` integer,
	`dm_at` integer,
	PRIMARY KEY(`guild_id`, `giveaway_id`, `user_id`)
);
--> statement-breakpoint
ALTER TABLE `giveaways` ADD `description` text;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `kind` text DEFAULT 'classic' NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `winner_count` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `sponsor_id` text;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `starts_at` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `ping_role_id` text;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `winner_role_id` text;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `coin_prize` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `min_account_age_ms` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `min_member_age_ms` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `boosters_only` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `require_all_roles` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `claim_within_ms` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `repeat_every_ms` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `repeated_at` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `round` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `announced_round` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `pool_hash` text;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `card_synced_at` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `legacy_reactions` integer DEFAULT false NOT NULL;--> statement-breakpoint
INSERT INTO `giveaway_winners` (`guild_id`, `giveaway_id`, `user_id`, `round`, `state`, `drawn_at`) SELECT `guild_id`, `id`, `winner_id`, 1, 'won', COALESCE(`drawn_at`, 0) FROM `giveaways` WHERE `winner_id` IS NOT NULL;--> statement-breakpoint
UPDATE `giveaways` SET `round` = 1, `announced_round` = 1 WHERE `status` = 'ended';--> statement-breakpoint
UPDATE `giveaways` SET `legacy_reactions` = 1 WHERE `status` = 'open' AND `message_id` IS NOT NULL;--> statement-breakpoint
ALTER TABLE `giveaways` DROP COLUMN `winner_id`;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `giveaway_manager_role_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `giveaway_ping_role_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `giveaway_dm_winners` integer DEFAULT false NOT NULL;