CREATE TABLE `meal_settings` (
	`id` integer PRIMARY KEY NOT NULL,
	`prepare_week_enabled` integer NOT NULL,
	`prepare_week_day` integer NOT NULL,
	`prepare_week_time` text NOT NULL,
	`before_cooking_enabled` integer NOT NULL,
	`before_cooking_time` text NOT NULL,
	`default_servings` integer NOT NULL,
	CONSTRAINT "meal_settings_single_check" CHECK("meal_settings"."id" = 1),
	CONSTRAINT "meal_settings_day_check" CHECK("meal_settings"."prepare_week_day" BETWEEN 1 AND 7),
	CONSTRAINT "meal_settings_servings_check" CHECK("meal_settings"."default_servings" BETWEEN 1 AND 50)
);
--> statement-breakpoint
CREATE TABLE `meal_slots` (
	`id` text PRIMARY KEY NOT NULL,
	`date` text NOT NULL,
	`meal` text NOT NULL,
	`recipe_id` text,
	`text` text,
	`leftovers_of` text,
	`servings` integer,
	`leftover_servings` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`recipe_id`) REFERENCES `recipes`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`leftovers_of`) REFERENCES `meal_slots`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "meal_slots_meal_check" CHECK("meal_slots"."meal" IN ('lunch', 'dinner')),
	CONSTRAINT "meal_slots_content_check" CHECK(("meal_slots"."recipe_id" IS NOT NULL) + ("meal_slots"."text" IS NOT NULL) + ("meal_slots"."leftovers_of" IS NOT NULL) = 1),
	CONSTRAINT "meal_slots_servings_check" CHECK(("meal_slots"."text" IS NOT NULL AND "meal_slots"."servings" IS NULL) OR ("meal_slots"."text" IS NULL AND "meal_slots"."servings" IS NOT NULL AND "meal_slots"."servings" BETWEEN 1 AND 50)),
	CONSTRAINT "meal_slots_leftover_servings_check" CHECK("meal_slots"."leftover_servings" BETWEEN 0 AND 50 AND ("meal_slots"."recipe_id" IS NOT NULL OR "meal_slots"."leftover_servings" = 0))
);
--> statement-breakpoint
CREATE INDEX `meal_slots_recipe_id_idx` ON `meal_slots` (`recipe_id`);--> statement-breakpoint
CREATE INDEX `meal_slots_leftovers_of_idx` ON `meal_slots` (`leftovers_of`);--> statement-breakpoint
CREATE UNIQUE INDEX `meal_slots_date_meal_unique` ON `meal_slots` (`date`,`meal`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_list_items` (
	`id` text PRIMARY KEY NOT NULL,
	`list_id` text NOT NULL,
	`text` text NOT NULL,
	`checked` integer DEFAULT false NOT NULL,
	`position` integer NOT NULL,
	`checked_at` integer,
	`aisle` text,
	FOREIGN KEY (`list_id`) REFERENCES `lists`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "list_items_checked_at_check" CHECK(("__new_list_items"."checked" = 1 AND "__new_list_items"."checked_at" IS NOT NULL) OR ("__new_list_items"."checked" = 0 AND "__new_list_items"."checked_at" IS NULL)),
	CONSTRAINT "list_items_aisle_check" CHECK("__new_list_items"."aisle" IS NULL OR "__new_list_items"."aisle" IN ('produce', 'butcher', 'fish', 'dairy', 'bakery', 'grocery', 'frozen', 'drinks', 'hygiene', 'home'))
);
--> statement-breakpoint
INSERT INTO `__new_list_items`("id", "list_id", "text", "checked", "position", "checked_at", "aisle") SELECT "id", "list_id", "text", "checked", "position", "checked_at", NULL FROM `list_items`;--> statement-breakpoint
DROP TABLE `list_items`;--> statement-breakpoint
ALTER TABLE `__new_list_items` RENAME TO `list_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `list_items_list_id_idx` ON `list_items` (`list_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `list_items_list_id_position_unique` ON `list_items` (`list_id`,`position`);