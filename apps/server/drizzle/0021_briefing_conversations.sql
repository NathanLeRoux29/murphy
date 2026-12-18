CREATE TABLE `briefing_conversations` (
	`day` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `briefing_conversations_conversation_id_unique` ON `briefing_conversations` (`conversation_id`);