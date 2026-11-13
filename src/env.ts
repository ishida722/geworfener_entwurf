import type { Actor } from "./domain/actor";
import type { DomainContext } from "./domain/context";

export type Bindings = {
  DB: D1Database;
  FILES: R2Bucket;
  TIME_ZONE: string;
  // ローカル開発用。"true" のとき Bearer なしのリクエストを人間として扱う
  DEV_USER_AUTH?: string;
};

export type AppEnv = {
  Bindings: Bindings;
  Variables: { ctx: DomainContext; actor: Actor };
};
