CREATE TABLE `greetings` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`period` text NOT NULL,
	`title` text NOT NULL,
	`subtitle` text NOT NULL,
	`created_at` integer NOT NULL,
	CONSTRAINT "greetings_period_check" CHECK("greetings"."period" IN ('morning', 'midday', 'afternoon', 'evening', 'night'))
);
--> statement-breakpoint
CREATE INDEX `greetings_date_idx` ON `greetings` (`date`);