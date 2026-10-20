import { createMiddleware } from "hono/factory";
import { USER } from "../domain/actor";
import { authenticateAgent } from "../domain/agents";
import { createDomainContext } from "../domain/context";
import type { AppEnv } from "../env";

// 認証で確定した主体を actor とする。リクエスト側の自己申告は使わない
export const authenticate = createMiddleware<AppEnv>(async (c, next) => {
  const ctx = createDomainContext(c.env.DB, c.env.TIME_ZONE);
  c.set("ctx", ctx);

  const header = c.req.header("Authorization");
  if (header?.startsWith("Bearer ")) {
    const agent = await authenticateAgent(ctx, header.slice("Bearer ".length));
    if (!agent) return c.json({ error: "unauthorized", message: "トークンが無効です" }, 401);
    c.set("actor", agent);
  } else if (c.env.DEV_USER_AUTH === "true") {
    // TODO: 本番は Cloudflare Access の JWT を検証して人間とみなす
    c.set("actor", USER);
  } else {
    return c.json({ error: "unauthorized", message: "認証が必要です" }, 401);
  }
  await next();
});

export const requireUser = createMiddleware<AppEnv>(async (c, next) => {
  if (c.var.actor.type !== "user") {
    return c.json({ error: "forbidden", message: "人間のみ実行できます" }, 403);
  }
  await next();
});

export const requireAgent = createMiddleware<AppEnv>(async (c, next) => {
  if (c.var.actor.type !== "agent") {
    return c.json({ error: "forbidden", message: "エージェントのみ実行できます" }, 403);
  }
  await next();
});
