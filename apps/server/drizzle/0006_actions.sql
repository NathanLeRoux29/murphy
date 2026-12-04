CREATE TABLE `actions` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`tool` text NOT NULL,
	`state` text NOT NULL,
	`args` text NOT NULL,
	`proposal` text NOT NULL,
	`result` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "actions_state_check" CHECK("actions"."state" IN ('pending', 'running', 'done', 'failed', 'cancelled'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `actions_message_id_unique` ON `actions` (`message_id`);