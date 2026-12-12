ALTER TABLE `ai_chat_turns` ADD `question_id` text;--> statement-breakpoint
CREATE INDEX `ai_chat_turns_question_idx` ON `ai_chat_turns` (`question_id`);