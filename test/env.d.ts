import type { D1Migration } from "@cloudflare/vitest-plugin";

declare global {
  namespace Cloudflare {
    interface Env {
      DB: D1Database;
      FILES: R2Bucket;
      TIME_ZONE: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
