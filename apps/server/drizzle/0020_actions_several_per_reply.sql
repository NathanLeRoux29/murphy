DROP INDEX `actions_message_id_unique`;--> statement-breakpoint
CREATE INDEX `actions_message_id_idx` ON `actions` (`message_id`);