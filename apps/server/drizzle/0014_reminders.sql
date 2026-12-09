CREATE TABLE `reminders` (
	`id` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`due_at` integer NOT NULL,
	`anchor_minutes` integer NOT NULL,
	`time_zone` text NOT NULL,
	`repeat` text NOT NULL,
	`status` text NOT NULL,
	`done_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "reminders_status_check" CHECK("reminders"."status" IN ('active', 'done', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX `reminders_status_due_at_idx` ON `reminders` (`status`,`due_at`);--> statement-breakpoint
CREATE TABLE `timers` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text,
	`ends_at` integer NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "timers_status_check" CHECK("timers"."status" IN ('running', 'done', 'cancelled'))
);
--> statement-breakpoint
CREATE INDEX `timers_status_ends_at_idx` ON `timers` (`status`,`ends_at`);