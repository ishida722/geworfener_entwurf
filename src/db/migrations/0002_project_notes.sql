CREATE TABLE `project_note` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`author_type` text NOT NULL,
	`author_id` text NOT NULL,
	`body` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "project_note_author_type_check" CHECK("project_note"."author_type" IN ('user', 'agent'))
);
--> statement-breakpoint
CREATE INDEX `project_note_project_idx` ON `project_note` (`project_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `project` ADD `description` text;