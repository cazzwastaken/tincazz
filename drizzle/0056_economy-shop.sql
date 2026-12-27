CREATE TABLE `shop_cosmetics` (
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`item_id` text NOT NULL,
	`kind` text NOT NULL,
	`equipped` integer DEFAULT false NOT NULL,
	`price_paid` integer NOT NULL,
	`bought_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `user_id`, `item_id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_cosmetics_equipped_idx` ON `shop_cosmetics` (`guild_id`,`user_id`,`kind`) WHERE "shop_cosmetics"."equipped" = 1;--> statement-breakpoint
ALTER TABLE `wallets` ADD `streak_freeze` integer DEFAULT false NOT NULL;