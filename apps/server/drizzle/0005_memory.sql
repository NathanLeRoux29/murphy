CREATE TABLE `memory_events` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`fact_id` text NOT NULL,
	`text` text NOT NULL,
	`origin` text NOT NULL,
	`previous` text,
	`previous_origin` text,
	`reason` text,
	`replaced_by` text,
	`fact_revision` integer NOT NULL,
	`fact_created_at` integer,
	`fact_conversation_id` text,
	`undone` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`fact_conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "memory_events_kind_check" CHECK("memory_events"."kind" IN ('saved', 'updated', 'forgotten')),
	CONSTRAINT "memory_events_origin_check" CHECK("memory_events"."origin" IN ('said', 'inferred', 'manual') AND ("memory_events"."previous_origin" IS NULL OR "memory_events"."previous_origin" IN ('said', 'inferred', 'manual'))),
	CONSTRAINT "memory_events_reason_check" CHECK("memory_events"."reason" IS NULL OR "memory_events"."reason" = 'make_room')
);
--> statement-breakpoint
CREATE INDEX `memory_events_fact_id_idx` ON `memory_events` (`fact_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `memory_events_message_id_seq_unique` ON `memory_events` (`message_id`,`seq`);--> statement-breakpoint
CREATE TABLE `memory_facts` (
	`id` text PRIMARY KEY NOT NULL,
	`text` text NOT NULL,
	`origin` text NOT NULL,
	`conversation_id` text,
	`revision` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "memory_facts_origin_check" CHECK("memory_facts"."origin" IN ('said', 'inferred', 'manual'))
);
--> statement-breakpoint
CREATE INDEX `memory_facts_created_at_idx` ON `memory_facts` (`created_at`);--> statement-breakpoint
-- The search index forgets for good: a deleted message leaves none of its words in the file.
INSERT INTO `messages_fts`(`messages_fts`, `rank`) VALUES('secure-delete', 1);
