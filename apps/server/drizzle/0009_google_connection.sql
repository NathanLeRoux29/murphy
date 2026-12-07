CREATE TABLE `google_connection` (
	`id` integer PRIMARY KEY NOT NULL,
	`refresh_token` text NOT NULL,
	`scope` text NOT NULL,
	`state` text NOT NULL,
	`connected_at` integer NOT NULL,
	CONSTRAINT "google_connection_single_row" CHECK("google_connection"."id" = 1),
	CONSTRAINT "google_connection_state_check" CHECK("google_connection"."state" IN ('connected', 'expired'))
);
