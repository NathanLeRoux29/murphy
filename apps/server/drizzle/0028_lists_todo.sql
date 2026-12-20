ALTER TABLE `lists` ADD `fixed` integer DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `lists_fixed_unique` ON `lists` (`fixed`) WHERE "lists"."fixed" = 1;--> statement-breakpoint
-- The fixed list « À faire » (#457). A list of things to do the owner already keeps becomes it:
-- its name key (lowercase, without accents) is one of these, and among several, the first in
-- this order wins (the keys being unique, the order alone decides). It takes the name « À faire »;
-- its items and dates stay. The other lists stay as they are.
UPDATE `lists` SET `fixed` = 1, `name` = 'À faire', `name_key` = 'a faire'
WHERE `id` = (
	SELECT `id` FROM `lists`
	WHERE `name_key` IN ('a faire', 'taches', 'tache', 'to do', 'todo', 'to-do', 'to do list', 'todo list', 'to-do list', 'choses a faire', 'liste de taches', 'liste des taches', 'mes taches')
	ORDER BY CASE `name_key`
		WHEN 'a faire' THEN 0
		WHEN 'taches' THEN 1
		WHEN 'tache' THEN 2
		WHEN 'to do' THEN 3
		WHEN 'todo' THEN 4
		WHEN 'to-do' THEN 5
		WHEN 'to do list' THEN 6
		WHEN 'todo list' THEN 7
		WHEN 'to-do list' THEN 8
		WHEN 'choses a faire' THEN 9
		WHEN 'liste de taches' THEN 10
		WHEN 'liste des taches' THEN 11
		ELSE 12
	END
	LIMIT 1
);--> statement-breakpoint
-- None: « À faire » is created, empty, with a random UUID of version 4 (as `randomUUID` gives)
-- and the dates of the upgrade, in milliseconds. On a shelf already holding the 50 lists, it is
-- one past the ceiling: nothing breaks, the owner creates a list again once two are removed.
INSERT INTO `lists` (`id`, `name`, `name_key`, `fixed`, `created_at`, `updated_at`)
SELECT
	lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-' || substr('89ab', 1 + (random() & 3), 1) || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))),
	'À faire',
	'a faire',
	1,
	CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER),
	CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
WHERE NOT EXISTS (SELECT 1 FROM `lists` WHERE `fixed` = 1);
