ALTER TABLE `agent` ADD `access_subject` text;--> statement-breakpoint
CREATE UNIQUE INDEX `agent_access_subject_unique` ON `agent` (`access_subject`);