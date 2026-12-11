-- project の CHECK 制約に paused を足すため作り直す。D1 では PRAGMA foreign_keys=OFF が効かないので、
-- 外部キーの検査をコミット時まで遅らせる(task / project_note が project を参照している)
PRAGMA defer_foreign_keys = on;--> statement-breakpoint
CREATE TABLE `__new_project` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`completion_condition` text,
	`description` text,
	`status` text DEFAULT 'active' NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "project_status_check" CHECK("__new_project"."status" IN ('active', 'paused', 'someday', 'done', 'dropped')),
	CONSTRAINT "project_default_check" CHECK(("__new_project"."is_default" = 0 AND "__new_project"."completion_condition" IS NOT NULL) OR ("__new_project"."is_default" = 1 AND "__new_project"."status" = 'active'))
);
--> statement-breakpoint
INSERT INTO `__new_project`("id", "name", "completion_condition", "description", "status", "is_default", "created_at", "updated_at") SELECT "id", "name", "completion_condition", "description", "status", "is_default", "created_at", "updated_at" FROM `project`;--> statement-breakpoint
DROP TABLE `project`;--> statement-breakpoint
ALTER TABLE `__new_project` RENAME TO `project`;--> statement-breakpoint
PRAGMA defer_foreign_keys = off;--> statement-breakpoint
CREATE UNIQUE INDEX `project_single_default` ON `project` (`is_default`) WHERE "project"."is_default" = 1;