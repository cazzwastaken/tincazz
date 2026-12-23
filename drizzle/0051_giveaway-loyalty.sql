ALTER TABLE `giveaway_entries` ADD `joined_at` integer;--> statement-breakpoint
ALTER TABLE `giveaways` ADD `loyalty` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `giveaway_loyalty` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX `ledger_chat_idx` ON `ledger` (`guild_id`,`user_id`,`created_at`) WHERE reason = 'chat';