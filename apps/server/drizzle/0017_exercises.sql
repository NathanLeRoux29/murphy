CREATE TABLE `exercises` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`name` text NOT NULL,
	`translated` integer NOT NULL,
	`steps` text NOT NULL,
	`mistakes` text NOT NULL,
	`primary_muscles` text NOT NULL,
	`secondary_muscles` text NOT NULL,
	`equipment` text NOT NULL,
	`level` text,
	`image_start` text,
	`image_end` text,
	`source` text NOT NULL,
	`license` text,
	`name_key` text NOT NULL,
	`primary_muscles_key` text NOT NULL,
	`secondary_muscles_key` text NOT NULL,
	`equipment_key` text NOT NULL,
	CONSTRAINT "exercises_source_check" CHECK("exercises"."source" IN ('everkinetic', 'murphy')),
	CONSTRAINT "exercises_level_check" CHECK("exercises"."level" IS NULL OR "exercises"."level" IN ('beginner', 'intermediate', 'advanced')),
	CONSTRAINT "exercises_images_check" CHECK(("exercises"."image_start" IS NULL) = ("exercises"."image_end" IS NULL) AND ("exercises"."source" = 'everkinetic' OR "exercises"."image_start" IS NULL)),
	CONSTRAINT "exercises_license_check" CHECK("exercises"."source" = 'murphy' OR "exercises"."license" IS NOT NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `exercises_slug_unique` ON `exercises` (`slug`);