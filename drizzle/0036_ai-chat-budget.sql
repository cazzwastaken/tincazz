CREATE TABLE `ai_chat_budget` (
	`day` text PRIMARY KEY NOT NULL,
	`spent` integer DEFAULT 0 NOT NULL,
	`notice_sent` integer DEFAULT false NOT NULL,
	CONSTRAINT "ai_chat_budget_spent_non_negative" CHECK("ai_chat_budget"."spent" >= 0)
);
