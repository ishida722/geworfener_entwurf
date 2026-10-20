import { Hono } from "hono";
import { api } from "./api";
import type { AppEnv } from "./env";
import { mcp } from "./mcp";

const app = new Hono<AppEnv>().route("/api", api).route("/mcp", mcp);

export default app;
export type AppType = typeof app;
