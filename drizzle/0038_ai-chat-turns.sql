CREATE TABLE `ai_chat_turns` (
	`reply_id` text PRIMARY KEY NOT NULL,
	`guild_id` text NOT NULL,
	`channel_id` text NOT NULL,
	`user_id` text NOT NULL,
	`parent_id` text,
	`question` text NOT NULL,
	`answer` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ai_chat_turns_created_at_idx` ON `ai_chat_turns` (`created_at`);--> statement-breakpoint
CREATE INDEX `ai_chat_turns_parent_idx` ON `ai_chat_turns` (`parent_id`);