import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// テストごとにデータを消す。既定プロジェクトはマイグレーションで入るので残す
beforeEach(async () => {
  await env.DB.batch(
    [
      "DELETE FROM comment",
      "DELETE FROM project_note",
      "DELETE FROM task_event",
      "DELETE FROM context",
      "DELETE FROM task",
      "DELETE FROM agent",
      "DELETE FROM project WHERE is_default = 0",
    ].map((q) => env.DB.prepare(q)),
  );
});
