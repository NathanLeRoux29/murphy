CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`prefix` text NOT NULL,
	`kind` text NOT NULL,
	`url` text,
	`auth_header` text,
	`secret` text,
	`argv` text,
	`env` text,
	`state` text NOT NULL,
	`state_since` integer NOT NULL,
	`error` text,
	`error_line` text,
	`created_at` integer NOT NULL,
	CONSTRAINT "mcp_servers_kind_check" CHECK("mcp_servers"."kind" IN ('remote', 'local')),
	CONSTRAINT "mcp_servers_state_check" CHECK("mcp_servers"."state" IN ('connected', 'unreachable', 'error'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_servers_name_key_unique` ON `mcp_servers` (`name_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_servers_prefix_unique` ON `mcp_servers` (`prefix`);--> statement-breakpoint
CREATE TABLE `mcp_tools` (
	`server_id` text NOT NULL,
	`name` text NOT NULL,
	`exposed_name` text NOT NULL,
	`description` text NOT NULL,
	`input_schema` text,
	`read_only` integer NOT NULL,
	`fingerprint` text NOT NULL,
	`enabled` integer NOT NULL,
	`confirm` integer DEFAULT true NOT NULL,
	`confirm_restored` integer DEFAULT false NOT NULL,
	`review` text,
	`changes` text DEFAULT '[]' NOT NULL,
	`previous_description` text,
	`refused` text,
	`present` integer DEFAULT true NOT NULL,
	`position` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`server_id`, `name`),
	FOREIGN KEY (`server_id`) REFERENCES `mcp_servers`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_tools_exposed_name_unique` ON `mcp_tools` (`exposed_name`);