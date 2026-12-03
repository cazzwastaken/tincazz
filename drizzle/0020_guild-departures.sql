CREATE TABLE `departed_guilds` (
	`guild_id` text PRIMARY KEY NOT NULL,
	`departed_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `spins_created_idx` ON `spins` (`created_at`);