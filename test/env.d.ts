import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      TIME_ZONE: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
