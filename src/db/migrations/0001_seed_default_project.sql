-- 単発アクション用の既定プロジェクト
INSERT INTO `project` (`id`, `name`, `completion_condition`, `status`, `is_default`, `created_at`, `updated_at`)
VALUES ('default', '単発アクション', NULL, 'active', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
