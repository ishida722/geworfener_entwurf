import { Hono } from "hono";
import { api } from "./api";
import type { AppEnv } from "./env";

const app = new Hono<AppEnv>().route("/api", api);

export default app;
export type AppType = typeof app;
