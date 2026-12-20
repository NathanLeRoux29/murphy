CREATE TABLE `gmail_watch` (
	`id` integer PRIMARY KEY NOT NULL,
	`history_id` text,
	`connected_at` integer,
	`expiry_notified` integer DEFAULT false NOT NULL,
	`last_poll_at` integer,
	CONSTRAINT "gmail_watch_single_row" CHECK("gmail_watch"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE `mail_alert_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`claim_id` text NOT NULL,
	`access_expired` integer NOT NULL,
	`created_at` integer NOT NULL,
	`conversation_id` text,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_alert_batches_claim_id_unique` ON `mail_alert_batches` (`claim_id`);--> statement-breakpoint
CREATE TABLE `mail_alerts` (
	`id` text PRIMARY KEY NOT NULL,
	`seq` integer NOT NULL,
	`message_id` text NOT NULL,
	`thread_id` text NOT NULL,
	`sender` text NOT NULL,
	`subject` text NOT NULL,
	`summary` text NOT NULL,
	`reason` text NOT NULL,
	`received_at` integer NOT NULL,
	`batch_id` text,
	FOREIGN KEY (`batch_id`) REFERENCES `mail_alert_batches`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mail_alerts_seq_unique` ON `mail_alerts` (`seq`);--> statement-breakpoint
CREATE UNIQUE INDEX `mail_alerts_message_id_unique` ON `mail_alerts` (`message_id`);--> statement-breakpoint
CREATE INDEX `mail_alerts_batch_id_idx` ON `mail_alerts` (`batch_id`);--> statement-breakpoint
CREATE TABLE `mail_triage` (
	`message_id` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`received_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "mail_triage_state_check" CHECK("mail_triage"."state" IN ('pending', 'important', 'ordinary', 'skipped'))
);
--> statement-breakpoint
CREATE INDEX `mail_triage_state_received_at_idx` ON `mail_triage` (`state`,`received_at`);
