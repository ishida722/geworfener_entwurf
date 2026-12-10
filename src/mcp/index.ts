import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { Hono } from "hono";
import { authenticateWith } from "../auth/middleware";
import type { AppEnv } from "../env";
import { createMcpServer } from "./server";

// ステートレス: リクエストごとにサーバーとトランスポートを作る。状態はすべて D1 にある
// Access の JWT だけで来たリクエストは、Managed OAuth で接続した MCP クライアント(エージェント)として扱う
export const mcp = new Hono<AppEnv>().use(authenticateWith({ accessAs: "agent" })).all("/", async (c) => {
  const server = createMcpServer(c.var.ctx, c.var.actor);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});
