CREATE TABLE `training_week_conversations` (
	`program_id` text NOT NULL,
	`week_number` integer NOT NULL,
	`conversation_id` text NOT NULL,
	PRIMARY KEY(`program_id`, `week_number`),
	FOREIGN KEY (`program_id`) REFERENCES `training_programs`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `training_week_conversations_conversation_id_unique` ON `training_week_conversations` (`conversation_id`);--> statement-breakpoint
ALTER TABLE `messages` ADD `prompt` text;