DROP INDEX `wallets_guild_balance_idx`;--> statement-breakpoint
CREATE INDEX `wallets_guild_balance_idx` ON `wallets` (`guild_id`,`departed_at`,`balance`,`user_id`);