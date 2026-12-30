CREATE TABLE `pantry_items` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`quantity` real,
	`unit` text,
	`place` text NOT NULL,
	`expires_on` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "pantry_items_place_check" CHECK("pantry_items"."place" IN ('fridge', 'freezer', 'pantry')),
	CONSTRAINT "pantry_items_quantity_check" CHECK(("pantry_items"."quantity" IS NULL OR "pantry_items"."quantity" > 0) AND ("pantry_items"."unit" IS NULL OR "pantry_items"."quantity" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `pantry_items_place_idx` ON `pantry_items` (`place`);--> statement-breakpoint
CREATE TABLE `pantry_list_links` (
	`list_item_id` text PRIMARY KEY NOT NULL,
	`pantry_item_id` text NOT NULL,
	`quantity` real,
	`unit` text,
	FOREIGN KEY (`list_item_id`) REFERENCES `list_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pantry_item_id`) REFERENCES `pantry_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `pantry_list_links_pantry_item_id_idx` ON `pantry_list_links` (`pantry_item_id`);