CREATE TABLE `training_feedback` (
	`session_id` text PRIMARY KEY NOT NULL,
	`difficulty` integer NOT NULL,
	`form` text NOT NULL,
	`note` text,
	`at` integer NOT NULL,
	FOREIGN KEY (`session_id`) REFERENCES `training_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "training_feedback_form_check" CHECK("training_feedback"."form" IN ('tired', 'normal', 'fresh'))
);
--> statement-breakpoint
CREATE TABLE `training_pain_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`pain_id` text NOT NULL,
	`at` integer NOT NULL,
	`moment` text NOT NULL,
	`intensity` integer,
	`trend` text,
	`session_id` text,
	FOREIGN KEY (`pain_id`) REFERENCES `training_pains`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`session_id`) REFERENCES `training_sessions`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "training_pain_logs_value_check" CHECK(("training_pain_logs"."moment" IN ('during', 'check') AND "training_pain_logs"."intensity" IS NOT NULL AND "training_pain_logs"."trend" IS NULL) OR ("training_pain_logs"."moment" = 'next_morning' AND "training_pain_logs"."trend" IN ('better', 'same', 'worse') AND "training_pain_logs"."intensity" IS NULL)),
	CONSTRAINT "training_pain_logs_session_check" CHECK("training_pain_logs"."moment" = 'check' OR "training_pain_logs"."session_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `training_pain_logs_pain_at_idx` ON `training_pain_logs` (`pain_id`,`at`);--> statement-breakpoint
CREATE UNIQUE INDEX `training_pain_logs_session_moment_unique` ON `training_pain_logs` (`pain_id`,`session_id`,`moment`) WHERE "training_pain_logs"."moment" IN ('during', 'next_morning');--> statement-breakpoint
CREATE TABLE `training_pains` (
	`id` text PRIMARY KEY NOT NULL,
	`zone` text NOT NULL,
	`description` text,
	`since` text,
	`wakes_up` text,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "training_pains_status_check" CHECK("training_pains"."status" IN ('active', 'resolved'))
);
--> statement-breakpoint
CREATE TABLE `training_profile` (
	`id` integer PRIMARY KEY NOT NULL,
	`goal` text NOT NULL,
	`goal_day` text,
	`level` text NOT NULL,
	`equipment` text NOT NULL,
	`availability` text NOT NULL,
	`review_weekday` integer NOT NULL,
	`review_time` text NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "training_profile_single_row" CHECK("training_profile"."id" = 1),
	CONSTRAINT "training_profile_level_check" CHECK("training_profile"."level" IN ('beginner', 'intermediate', 'advanced'))
);
--> statement-breakpoint
CREATE TABLE `training_programs` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`goal` text NOT NULL,
	`start_day` text NOT NULL,
	`weeks` integer NOT NULL,
	`phases` text NOT NULL,
	`status` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "training_programs_status_check" CHECK("training_programs"."status" IN ('active', 'archived'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `training_programs_one_active` ON `training_programs` (`status`) WHERE "training_programs"."status" = 'active';--> statement-breakpoint
CREATE TABLE `training_run_logs` (
	`session_id` text PRIMARY KEY NOT NULL,
	`distance_meters` integer,
	`duration_seconds` integer NOT NULL,
	`elevation_gain_meters` integer,
	`intervals_done` integer,
	`note` text,
	FOREIGN KEY (`session_id`) REFERENCES `training_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `training_session_exercises` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL,
	`position` integer NOT NULL,
	`exercise_id` text,
	`name` text NOT NULL,
	`sets` integer NOT NULL,
	`reps` integer,
	`duration_seconds` integer,
	`load_grams` integer,
	`rest_seconds` integer NOT NULL,
	`pain_tip` text,
	FOREIGN KEY (`session_id`) REFERENCES `training_sessions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `training_session_exercises_exercise_id_idx` ON `training_session_exercises` (`exercise_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `training_session_exercises_session_position_unique` ON `training_session_exercises` (`session_id`,`position`);--> statement-breakpoint
CREATE TABLE `training_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`program_id` text NOT NULL,
	`week_number` integer NOT NULL,
	`day` text NOT NULL,
	`time` text,
	`type` text NOT NULL,
	`title` text NOT NULL,
	`planned_minutes` integer NOT NULL,
	`why` text,
	`status` text NOT NULL,
	`original_day` text,
	`calendar_event_id` text,
	`run_blocks` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`program_id`) REFERENCES `training_programs`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "training_sessions_type_check" CHECK("training_sessions"."type" IN ('gym', 'home', 'run', 'trail')),
	CONSTRAINT "training_sessions_status_check" CHECK("training_sessions"."status" IN ('planned', 'done', 'skipped'))
);
--> statement-breakpoint
CREATE INDEX `training_sessions_program_week_idx` ON `training_sessions` (`program_id`,`week_number`);--> statement-breakpoint
CREATE TABLE `training_set_logs` (
	`id` text PRIMARY KEY NOT NULL,
	`session_exercise_id` text NOT NULL,
	`set_number` integer NOT NULL,
	`reps` integer,
	`load_grams` integer,
	`duration_seconds` integer,
	`at` integer NOT NULL,
	FOREIGN KEY (`session_exercise_id`) REFERENCES `training_session_exercises`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `training_set_logs_exercise_set_unique` ON `training_set_logs` (`session_exercise_id`,`set_number`);