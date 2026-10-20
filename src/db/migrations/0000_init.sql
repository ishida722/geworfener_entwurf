CREATE TABLE `agent` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_token_hash_unique` ON `agent` (`token_hash`);--> statement-breakpoint
CREATE TABLE `comment` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "comment_author_type_check" CHECK("comment"."author_type" IN ('user', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `comment_task_idx` ON `comment` (`task_id`);--> statement-breakpoint
CREATE TABLE `context` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_type` text NOT NULL,
	`owner_id` text NOT NULL,
	`key` text NOT NULL,
	`kind` text NOT NULL,
	`value` text NOT NULL,
	`description` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "context_owner_type_check" CHECK("context"."owner_type" IN ('project', 'task')),
	CONSTRAINT "context_kind_check" CHECK("context"."kind" IN ('text', 'url', 'file'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `context_owner_key` ON `context` (`owner_type`,`owner_id`,`key`);--> statement-breakpoint
CREATE TABLE `project` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`completion_condition` text,
	`status` text DEFAULT 'active' NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "project_status_check" CHECK("project"."status" IN ('active', 'someday', 'done', 'dropped')),
	CONSTRAINT "project_default_check" CHECK(("project"."is_default" = 0 AND "project"."completion_condition" IS NOT NULL) OR ("project"."is_default" = 1 AND "project"."status" = 'active'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `project_single_default` ON `project` (`is_default`) WHERE "project"."is_default" = 1;--> statement-breakpoint
CREATE TABLE `task` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`project_id` text,
	`status` text DEFAULT 'inbox' NOT NULL,
	`assignee_type` text DEFAULT 'user' NOT NULL,
	`assignee_id` text,
	`due_on` text,
	`scheduled_on` text,
	`completed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_status_check" CHECK("task"."status" IN ('inbox', 'later', 'next', 'standby', 'doing', 'in_review', 'done', 'dropped')),
	CONSTRAINT "task_assignee_type_check" CHECK("task"."assignee_type" IN ('user', 'agent')),
	CONSTRAINT "task_project_required" CHECK("task"."status" IN ('inbox', 'dropped') OR "task"."project_id" IS NOT NULL),
	CONSTRAINT "task_agent_only_states" CHECK("task"."status" NOT IN ('standby', 'in_review') OR "task"."assignee_type" = 'agent'),
	CONSTRAINT "task_completed_at" CHECK(("task"."status" = 'done') = ("task"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE INDEX `task_status_idx` ON `task` (`status`);--> statement-breakpoint
CREATE INDEX `task_project_idx` ON `task` (`project_id`);--> statement-breakpoint
CREATE TABLE `task_event` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`from_status` text,
	`to_status` text NOT NULL,
	`actor_type` text NOT NULL,
	`actor_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `task`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "task_event_actor_type_check" CHECK("task_event"."actor_type" IN ('user', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `task_event_task_idx` ON `task_event` (`task_id`);