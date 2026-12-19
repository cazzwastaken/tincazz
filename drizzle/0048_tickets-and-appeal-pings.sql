CREATE TABLE `ticket_categories` (
	`guild_id` text NOT NULL,
	`id` integer NOT NULL,
	`panel_id` integer NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`emoji` text,
	`description` text,
	`mode` text DEFAULT 'thread' NOT NULL,
	`parent_id` text,
	`welcome` text,
	`ping_staff` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `id`)
);
--> statement-breakpoint
CREATE INDEX `ticket_categories_panel_idx` ON `ticket_categories` (`guild_id`,`panel_id`);--> statement-breakpoint
CREATE TABLE `ticket_panels` (
	`guild_id` text NOT NULL,
	`id` integer NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text,
	`title` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`style` text DEFAULT 'buttons' NOT NULL,
	`created_by` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`guild_id`, `id`)
);
--> statement-breakpoint
CREATE TABLE `ticket_questions` (
	`guild_id` text NOT NULL,
	`category_id` integer NOT NULL,
	`position` integer NOT NULL,
	`label` text NOT NULL,
	`placeholder` text,
	`style` text DEFAULT 'paragraph' NOT NULL,
	`required` integer DEFAULT true NOT NULL,
	PRIMARY KEY(`guild_id`, `category_id`, `position`)
);
--> statement-breakpoint
CREATE TABLE `ticket_staff_roles` (
	`guild_id` text NOT NULL,
	`category_id` integer NOT NULL,
	`role_id` text NOT NULL,
	PRIMARY KEY(`guild_id`, `category_id`, `role_id`)
);
--> statement-breakpoint
CREATE TABLE `tickets` (
	`guild_id` text NOT NULL,
	`id` integer NOT NULL,
	`category_id` integer NOT NULL,
	`opener_id` text NOT NULL,
	`mode` text NOT NULL,
	`channel_id` text,
	`header_message_id` text,
	`status` text NOT NULL,
	`creation_id` text NOT NULL,
	`answers` text DEFAULT '[]' NOT NULL,
	`claimed_by` text,
	`created_at` integer NOT NULL,
	`last_activity_at` integer NOT NULL,
	`closed_at` integer,
	`closed_by` text,
	`close_reason` text,
	PRIMARY KEY(`guild_id`, `id`)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tickets_creation_id_unique` ON `tickets` (`creation_id`);--> statement-breakpoint
CREATE INDEX `tickets_opener_idx` ON `tickets` (`guild_id`,`opener_id`,`status`);--> statement-breakpoint
CREATE INDEX `tickets_channel_idx` ON `tickets` (`channel_id`);--> statement-breakpoint
CREATE INDEX `tickets_activity_idx` ON `tickets` (`status`,`last_activity_at`);--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `appeals_ping_role_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `ticket_transcript_channel_id` text;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `ticket_max_open` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `guild_settings` ADD `ticket_auto_close_hours` integer;