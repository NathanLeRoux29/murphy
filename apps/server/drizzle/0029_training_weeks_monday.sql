-- The weeks of the training programs run from Monday to Sunday (#469): week 1 from the start to
-- the Sunday of the same week, or to the Sunday after from a Friday, a Saturday or a Sunday (8 to
-- 10 days); every other week from Monday to Sunday; as many weeks as before. The week of each
-- session of every program, active or archived, is read again from its day, as `programWeekOf`
-- does: week 1 up to the last day of week 1 (before the start too), the last week past the end.
-- Only the sessions whose week changes are written, and they take the time of the upgrade, in
-- milliseconds: a card still pending that froze one fails as « changed since ». Their day, hour,
-- status, first day and event stay; nothing else moves (programs, phases, conversations of the
-- weeks, cards written). Read again, every week stays as it is: running it twice changes nothing.
WITH `renumbered` AS (
	SELECT
		`training_sessions`.`id` AS `id`,
		CASE
			WHEN `training_sessions`.`day` <= `first_week`.`last_day` THEN 1
			ELSE MIN(
				`first_week`.`weeks`,
				2 + CAST((julianday(`training_sessions`.`day`) - julianday(`first_week`.`last_day`) - 1) / 7 AS INTEGER)
			)
		END AS `week_number`
	FROM `training_sessions`
	JOIN (
		SELECT
			`id`,
			`weeks`,
			date(`start_day`, '+' || (CASE strftime('%w', `start_day`)
				WHEN '1' THEN 6
				WHEN '2' THEN 5
				WHEN '3' THEN 4
				WHEN '4' THEN 3
				WHEN '5' THEN 9
				WHEN '6' THEN 8
				ELSE 7
			END) || ' days') AS `last_day`
		FROM `training_programs`
	) AS `first_week` ON `first_week`.`id` = `training_sessions`.`program_id`
	WHERE `first_week`.`last_day` IS NOT NULL AND date(`training_sessions`.`day`) IS NOT NULL
)
UPDATE `training_sessions`
SET
	`week_number` = `renumbered`.`week_number`,
	`updated_at` = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
FROM `renumbered`
WHERE `renumbered`.`id` = `training_sessions`.`id`
	AND `renumbered`.`week_number` IS NOT NULL
	AND `renumbered`.`week_number` <> `training_sessions`.`week_number`;
