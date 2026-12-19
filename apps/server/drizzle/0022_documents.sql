CREATE TABLE `document_parts` (
	`id` integer PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`position` integer NOT NULL,
	`title` text,
	`text` text NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_parts_document_id_position_unique` ON `document_parts` (`document_id`,`position`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`media_type` text NOT NULL,
	`bytes` integer NOT NULL,
	`pages` integer,
	`sheets` integer,
	`created_at` integer NOT NULL,
	`position` integer,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "documents_kind_check" CHECK("documents"."kind" IN ('pdf', 'pdf-scanned', 'word', 'sheet', 'text'))
);
--> statement-breakpoint
CREATE INDEX `documents_message_id_idx` ON `documents` (`message_id`);--> statement-breakpoint
-- The search in the documents (the `documents` tool): an FTS5 table whose text is that of
-- `document_parts` (external content), accents and case ignored, keyed by `document_parts.id`.
-- The name of a sheet is found too. Triggers keep it in step; a part is never rewritten.
CREATE VIRTUAL TABLE `document_parts_fts` USING fts5(
  `title`,
  `text`,
  content = 'document_parts',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2'
);
--> statement-breakpoint
-- A part removed leaves nothing of its words in the index's pages.
INSERT INTO `document_parts_fts`(`document_parts_fts`, `rank`) VALUES('secure-delete', 1);
--> statement-breakpoint
CREATE TRIGGER `document_parts_fts_insert` AFTER INSERT ON `document_parts` BEGIN
  INSERT INTO `document_parts_fts` (`rowid`, `title`, `text`) VALUES (new.`id`, new.`title`, new.`text`);
END;
--> statement-breakpoint
-- Whatever removes a part: its document removed or purged, its message or conversation deleted.
CREATE TRIGGER `document_parts_fts_delete` AFTER DELETE ON `document_parts` BEGIN
  INSERT INTO `document_parts_fts` (`document_parts_fts`, `rowid`, `title`, `text`)
    VALUES ('delete', old.`id`, old.`title`, old.`text`);
END;
--> statement-breakpoint
CREATE TRIGGER `document_parts_fts_update` AFTER UPDATE ON `document_parts` BEGIN
  INSERT INTO `document_parts_fts` (`document_parts_fts`, `rowid`, `title`, `text`)
    VALUES ('delete', old.`id`, old.`title`, old.`text`);
  INSERT INTO `document_parts_fts` (`rowid`, `title`, `text`) VALUES (new.`id`, new.`title`, new.`text`);
END;
