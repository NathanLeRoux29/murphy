-- The search in earlier conversations (search_conversations): an ordinary FTS5 table, which keeps
-- its own copy of each text, accents and case ignored. Triggers keep it in step with the messages.
CREATE VIRTUAL TABLE `messages_fts` USING fts5(
  `content`,
  `message_id` UNINDEXED,
  `conversation_id` UNINDEXED,
  `created_at` UNINDEXED,
  tokenize = 'unicode61 remove_diacritics 2'
);
--> statement-breakpoint
-- The row of each indexed message in `messages_fts`, by key: FTS5 cannot index its UNINDEXED
-- columns, and finding a message by `message_id` there would read the whole index. The rowid of
-- an indexed message is `fts_rowid`, an INTEGER PRIMARY KEY that VACUUM keeps, never the
-- implicit rowid of `messages`, which it may renumber.
CREATE TABLE `messages_fts_map` (
  `fts_rowid` integer PRIMARY KEY NOT NULL,
  `message_id` text NOT NULL,
  `conversation_id` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `messages_fts_map_message_id_unique` ON `messages_fts_map` (`message_id`);
--> statement-breakpoint
CREATE INDEX `messages_fts_map_conversation_id_idx` ON `messages_fts_map` (`conversation_id`);
--> statement-breakpoint
-- Every message already written, the owner's and Murphy's: an empty text has nothing to find.
INSERT INTO `messages_fts_map` (`message_id`, `conversation_id`)
  SELECT `id`, `conversation_id` FROM `messages` WHERE `content` <> '';
--> statement-breakpoint
INSERT INTO `messages_fts` (`rowid`, `content`, `message_id`, `conversation_id`, `created_at`)
  SELECT `map`.`fts_rowid`, `m`.`content`, `m`.`id`, `m`.`conversation_id`, `m`.`created_at`
  FROM `messages_fts_map` AS `map` JOIN `messages` AS `m` ON `m`.`id` = `map`.`message_id`;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_insert` AFTER INSERT ON `messages` WHEN new.`content` <> '' BEGIN
  INSERT INTO `messages_fts_map` (`message_id`, `conversation_id`)
    VALUES (new.`id`, new.`conversation_id`);
  INSERT INTO `messages_fts` (`rowid`, `content`, `message_id`, `conversation_id`, `created_at`)
    SELECT `fts_rowid`, new.`content`, new.`id`, new.`conversation_id`, new.`created_at`
    FROM `messages_fts_map` WHERE `message_id` = new.`id`;
END;
--> statement-breakpoint
-- On a change of the text only (a reply that ends, a retry): the bubbles of a reply are rewritten
-- in the same row while it streams, and must not index it again each time.
CREATE TRIGGER `messages_fts_update` AFTER UPDATE OF `content` ON `messages` BEGIN
  DELETE FROM `messages_fts`
    WHERE `rowid` = (SELECT `fts_rowid` FROM `messages_fts_map` WHERE `message_id` = old.`id`);
  DELETE FROM `messages_fts_map` WHERE `message_id` = old.`id`;
  INSERT INTO `messages_fts_map` (`message_id`, `conversation_id`)
    SELECT new.`id`, new.`conversation_id` WHERE new.`content` <> '';
  INSERT INTO `messages_fts` (`rowid`, `content`, `message_id`, `conversation_id`, `created_at`)
    SELECT `fts_rowid`, new.`content`, new.`id`, new.`conversation_id`, new.`created_at`
    FROM `messages_fts_map` WHERE `message_id` = new.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_delete` AFTER DELETE ON `messages` BEGIN
  DELETE FROM `messages_fts`
    WHERE `rowid` = (SELECT `fts_rowid` FROM `messages_fts_map` WHERE `message_id` = old.`id`);
  DELETE FROM `messages_fts_map` WHERE `message_id` = old.`id`;
END;
--> statement-breakpoint
-- A deleted conversation is no longer searchable, whatever removes its messages.
CREATE TRIGGER `conversations_fts_delete` AFTER DELETE ON `conversations` BEGIN
  DELETE FROM `messages_fts` WHERE `rowid` IN
    (SELECT `fts_rowid` FROM `messages_fts_map` WHERE `conversation_id` = old.`id`);
  DELETE FROM `messages_fts_map` WHERE `conversation_id` = old.`id`;
END;
