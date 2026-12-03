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
-- Every message already written, the owner's and Murphy's: an empty text has nothing to find.
INSERT INTO `messages_fts` (`content`, `message_id`, `conversation_id`, `created_at`)
  SELECT `content`, `id`, `conversation_id`, `created_at` FROM `messages` WHERE `content` <> '';
--> statement-breakpoint
CREATE TRIGGER `messages_fts_insert` AFTER INSERT ON `messages` WHEN new.`content` <> '' BEGIN
  INSERT INTO `messages_fts` (`content`, `message_id`, `conversation_id`, `created_at`)
    VALUES (new.`content`, new.`id`, new.`conversation_id`, new.`created_at`);
END;
--> statement-breakpoint
-- On a change of the text only (a reply that ends, a retry): the bubbles of a reply are rewritten
-- in the same row while it streams, and must not index it again each time.
CREATE TRIGGER `messages_fts_update` AFTER UPDATE OF `content` ON `messages` BEGIN
  DELETE FROM `messages_fts` WHERE `message_id` = old.`id`;
  INSERT INTO `messages_fts` (`content`, `message_id`, `conversation_id`, `created_at`)
    SELECT new.`content`, new.`id`, new.`conversation_id`, new.`created_at` WHERE new.`content` <> '';
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_delete` AFTER DELETE ON `messages` BEGIN
  DELETE FROM `messages_fts` WHERE `message_id` = old.`id`;
END;
--> statement-breakpoint
-- A deleted conversation is no longer searchable, whatever removes its messages.
CREATE TRIGGER `conversations_fts_delete` AFTER DELETE ON `conversations` BEGIN
  DELETE FROM `messages_fts` WHERE `conversation_id` = old.`id`;
END;
