DROP INDEX `ledger_user_idx`;--> statement-breakpoint
CREATE INDEX `ledger_user_time_idx` ON `ledger` (`guild_id`,`user_id`,`created_at`);