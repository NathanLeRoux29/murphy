PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__kept_training_card_writes` AS SELECT `action_id`, `created_at` FROM `training_card_writes`;--> statement-breakpoint
CREATE TABLE `__new_actions` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`tool` text NOT NULL,
	`state` text NOT NULL,
	`args` text NOT NULL,
	`proposal` text NOT NULL,
	`result` text,
	`failure` text,
	`refusal` text,
	`half_done` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "actions_state_check" CHECK("__new_actions"."state" IN ('pending', 'running', 'done', 'failed', 'cancelled')),
	CONSTRAINT "actions_failure_check" CHECK("__new_actions"."failure" IS NULL OR "__new_actions"."failure" IN ('outage', 'disconnected', 'changed', 'gone', 'refused')),
	CONSTRAINT "actions_refusal_check" CHECK("__new_actions"."refusal" IS NULL OR "__new_actions"."refusal" IN ('sending_limit', 'address', 'other'))
);
--> statement-breakpoint
INSERT INTO `__new_actions`("id", "message_id", "tool", "state", "args", "proposal", "result", "failure", "refusal", "half_done", "created_at", "updated_at") SELECT "id", "message_id", "tool", "state", "args", "proposal", "result", "failure", NULL, "half_done", "created_at", "updated_at" FROM `actions`;--> statement-breakpoint
DROP TABLE `actions`;--> statement-breakpoint
ALTER TABLE `__new_actions` RENAME TO `actions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `actions_message_id_idx` ON `actions` (`message_id`);--> statement-breakpoint
INSERT INTO `training_card_writes`(`action_id`, `created_at`) SELECT `action_id`, `created_at` FROM `__kept_training_card_writes` WHERE `action_id` IN (SELECT `id` FROM `actions`) AND `action_id` NOT IN (SELECT `action_id` FROM `training_card_writes`);--> statement-breakpoint
DROP TABLE `__kept_training_card_writes`;