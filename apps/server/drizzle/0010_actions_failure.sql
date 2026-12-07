PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`tool` text NOT NULL,
	`state` text NOT NULL,
	`args` text NOT NULL,
	`proposal` text NOT NULL,
	`result` text,
	`failure` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "actions_state_check" CHECK("__new_actions"."state" IN ('pending', 'running', 'done', 'failed', 'cancelled')),
	CONSTRAINT "actions_failure_check" CHECK("__new_actions"."failure" IS NULL OR "__new_actions"."failure" IN ('outage', 'disconnected', 'changed', 'gone'))
);
--> statement-breakpoint
INSERT INTO `__new_actions`("id", "message_id", "tool", "state", "args", "proposal", "result", "failure", "created_at", "updated_at") SELECT "id", "message_id", "tool", "state", "args", "proposal", "result", NULL, "created_at", "updated_at" FROM `actions`;--> statement-breakpoint
DROP TABLE `actions`;--> statement-breakpoint
ALTER TABLE `__new_actions` RENAME TO `actions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `actions_message_id_unique` ON `actions` (`message_id`);