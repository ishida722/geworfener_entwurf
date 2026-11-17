ALTER TABLE `task` ADD `position` real DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `task_status_position_idx` ON `task` (`status`,`position`);--> statement-breakpoint
-- 既存タスクの並び順を、これまでの表示順(締切 → 実行予定日 → 作成日時)で初期化する
UPDATE `task` SET `position` = ranked.rn
FROM (
  SELECT `id`, ROW_NUMBER() OVER (
    ORDER BY `due_on` IS NULL, `due_on`, `scheduled_on` IS NULL, `scheduled_on`, `created_at`
  ) AS rn
  FROM `task`
) AS ranked
WHERE `task`.`id` = ranked.`id`;
