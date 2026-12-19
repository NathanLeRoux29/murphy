PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_exercises` (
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
	CONSTRAINT "exercises_source_check" CHECK("__new_exercises"."source" IN ('everkinetic', 'free-exercise-db', 'murphy')),
	CONSTRAINT "exercises_level_check" CHECK("__new_exercises"."level" IS NULL OR "__new_exercises"."level" IN ('beginner', 'intermediate', 'advanced')),
	CONSTRAINT "exercises_images_check" CHECK(("__new_exercises"."image_start" IS NULL) = ("__new_exercises"."image_end" IS NULL) AND ("__new_exercises"."source" <> 'murphy' OR "__new_exercises"."image_start" IS NULL)),
	CONSTRAINT "exercises_license_check" CHECK("__new_exercises"."source" = 'murphy' OR "__new_exercises"."license" IS NOT NULL)
);
--> statement-breakpoint
INSERT INTO `__new_exercises`("id", "slug", "name", "translated", "steps", "mistakes", "primary_muscles", "secondary_muscles", "equipment", "level", "image_start", "image_end", "source", "license", "name_key", "primary_muscles_key", "secondary_muscles_key", "equipment_key") SELECT "id", "slug", "name", "translated", "steps", "mistakes", "primary_muscles", "secondary_muscles", "equipment", "level", "image_start", "image_end", "source", "license", "name_key", "primary_muscles_key", "secondary_muscles_key", "equipment_key" FROM `exercises`;--> statement-breakpoint
DROP TABLE `exercises`;--> statement-breakpoint
ALTER TABLE `__new_exercises` RENAME TO `exercises`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `exercises_slug_unique` ON `exercises` (`slug`);
