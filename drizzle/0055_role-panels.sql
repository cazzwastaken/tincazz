CREATE TABLE `role_panel_roles` (
	`guild_id` text NOT NULL,
	`role_id` text NOT NULL,
	`panel_id` integer NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`emoji` text,
	PRIMARY KEY(`guild_id`, `role_id`)
);
--> statement-breakpoint
CREATE INDEX `role_panel_roles_panel_idx` ON `role_panel_roles` (`guild_id`,`panel_id`);--> statement-breakpoint
CREATE TABLE `role_panels` (
	`guild_id` text NOT NULL,
	`id` integer NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`style` text DEFAULT 'buttons' NOT NULL,
	`mode` text DEFAULT 'any' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `role_panels_channel_idx` ON `role_panels` (`channel_id`);