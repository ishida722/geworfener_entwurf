import { createMiddleware } from "hono/factory";
import { USER } from "../domain/actor";
import { authenticateAgent } from "../domain/agents";
import { createDomainContext } from "../domain/context";
import type { AppEnv } from "../env";
import { ACCESS_JWT_HEADER, accessConfig, verifyAccessJwt } from "./access";

// 認証で確定した主体を actor とする。リクエスト側の自己申告は使わない
export const authenticate = createMiddleware<AppEnv>(async (c, next) => {
  const ctx = createDomainContext(c.env);
  c.set("ctx", ctx);

  const header = c.req.header("Authorization");
  const accessJwt = c.req.header(ACCESS_JWT_HEADER);
  if (header?.startsWith("Bearer ")) {
    const agent = await authenticateAgent(ctx, header.slice("Bearer ".length));
    if (!agent) return c.json({ error: "unauthorized", message: "トークンが無効です" }, 401);
    c.set("actor", agent);
  } else if (accessJwt !== undefined) {
    // Access を通ったリクエストは人間とみなす。検証に失敗しても DEV にはフォールバックしない
    try {
      await verifyAccessJwt(accessJwt, accessConfig(c.env));
    } catch {
      return c.json({ error: "unauthorized", message: "Access の認証情報が無効です" }, 401);
    }
    c.set("actor", USER);
  } else if (c.env.DEV_USER_AUTH === "true") {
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
