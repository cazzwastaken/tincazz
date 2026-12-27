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
CREATE TABLE `shop_role_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`guild_id` text NOT NULL,
	`role_id` text NOT NULL,
	`price` integer NOT NULL,
	`duration_ms` integer,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_role_items_guild_role_idx` ON `shop_role_items` (`guild_id`,`role_id`);--> statement-breakpoint
CREATE TABLE `shop_role_purchases` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`guild_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role_id` text NOT NULL,
	`price` integer NOT NULL,
	`duration_ms` integer,
	`status` text NOT NULL,
	`expires_at` integer,
	`next_try_at` integer,
	`blocked_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_role_purchases_live_idx` ON `shop_role_purchases` (`guild_id`,`user_id`,`role_id`) WHERE "shop_role_purchases"."status" in ('pending', 'active');--> statement-breakpoint
CREATE INDEX `shop_role_purchases_member_idx` ON `shop_role_purchases` (`guild_id`,`user_id`,`role_id`);--> statement-breakpoint
CREATE INDEX `shop_role_purchases_next_idx` ON `shop_role_purchases` (`next_try_at`);--> statement-breakpoint
ALTER TABLE `wallets` ADD `streak_freeze` integer DEFAULT false NOT NULL;