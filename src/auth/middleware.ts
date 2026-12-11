import { createMiddleware } from "hono/factory";
import { USER } from "../domain/actor";
import { authenticateAgent, findOrCreateAccessAgent } from "../domain/agents";
import { createDomainContext } from "../domain/context";
import type { AppEnv } from "../env";
import { ACCESS_JWT_HEADER, accessConfig, accessSubject, verifyAccessJwt } from "./access";

type AuthOptions = {
  // Access の JWT だけで来たリクエストを誰として扱うか。
  // 画面と REST は人間(ブラウザのログイン)。MCP はエージェント(Managed OAuth で接続した MCP クライアント)
  accessAs: "user" | "agent";
};

// 認証で確定した主体を actor とする。リクエスト側の自己申告は使わない
export const authenticateWith = ({ accessAs }: AuthOptions) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const ctx = createDomainContext(c.env);
    c.set("ctx", ctx);

    const header = c.req.header("Authorization");
    const accessJwt = c.req.header(ACCESS_JWT_HEADER);
    const bearer = header?.startsWith("Bearer ") ? header.slice("Bearer ".length) : undefined;
    const agent = bearer !== undefined ? await authenticateAgent(ctx, bearer) : undefined;

    if (agent) {
      c.set("actor", agent);
    } else if (bearer !== undefined && !(accessAs === "agent" && accessJwt !== undefined)) {
      return c.json({ error: "unauthorized", message: "トークンが無効です" }, 401);
    } else if (accessJwt !== undefined) {
      // Access を通ったリクエスト。検証に失敗しても DEV にはフォールバックしない。
      // MCP では、Managed OAuth のアクセストークンが Authorization に残って届くことがあるため、
      // 登録済みでない Bearer は無視して Access の JWT で認証する
      let payload;
      try {
        payload = await verifyAccessJwt(accessJwt, accessConfig(c.env));
      } catch {
        return c.json({ error: "unauthorized", message: "Access の認証情報が無効です" }, 401);
      }
      if (accessAs === "user") {
        c.set("actor", USER);
      } else {
        const subject = accessSubject(payload);
        if (!subject) {
          return c.json({ error: "unauthorized", message: "Access の認証情報に利用者がありません" }, 401);
        }
        c.set("actor", await findOrCreateAccessAgent(ctx, subject));
      }
    } else if (c.env.DEV_USER_AUTH === "true") {
      c.set("actor", USER);
    } else {
      return c.json({ error: "unauthorized", message: "認証が必要です" }, 401);
    }
    await next();
  });

export const authenticate = authenticateWith({ accessAs: "user" });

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
