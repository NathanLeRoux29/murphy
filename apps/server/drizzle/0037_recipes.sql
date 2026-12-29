CREATE TABLE `recipe_ingredients` (
	`recipe_id` text NOT NULL,
	`position` integer NOT NULL,
	`quantity` real,
	`unit` text,
	`name` text NOT NULL,
	`detail` text,
	PRIMARY KEY(`recipe_id`, `position`),
	FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `recipe_steps` (
	`recipe_id` text NOT NULL,
	`position` integer NOT NULL,
	`text` text NOT NULL,
	`duration_seconds` integer,
	PRIMARY KEY(`recipe_id`, `position`),
	FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `recipes` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`servings` integer NOT NULL,
	`prep_minutes` integer,
	`cook_minutes` integer,
	`category` text NOT NULL,
	`source_kind` text NOT NULL,
	`source_url` text,
	`source_site` text,
	`photo` text,
	`rating` integer,
	`again` integer DEFAULT false NOT NULL,
	`note` text,
	`search_key` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`cooked_at` integer,
	CONSTRAINT "recipes_category_check" CHECK("recipes"."category" IN ('starter', 'main', 'dessert', 'breakfast', 'drink', 'other')),
	CONSTRAINT "recipes_source_check" CHECK(("recipes"."source_kind" = 'link' AND "recipes"."source_url" IS NOT NULL AND "recipes"."source_site" IS NOT NULL) OR ("recipes"."source_kind" IN ('murphy', 'photo', 'manual') AND "recipes"."source_url" IS NULL AND "recipes"."source_site" IS NULL)),
	CONSTRAINT "recipes_rating_check" CHECK("recipes"."rating" IS NULL OR "recipes"."rating" BETWEEN 1 AND 5)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recipes_photo_unique` ON `recipes` (`photo`);