import { env } from "cloudflare:workers";
import type { AgentActor } from "../src/domain/actor";
import { createAgent } from "../src/domain/agents";
import { createDomainContext } from "../src/domain/context";
import { createProject } from "../src/domain/projects";

// 2026-10-20 10:00 JST
export const NOW = new Date("2026-10-20T01:00:00Z");
export const TODAY = "2026-10-20";

export const makeCtx = (now = NOW) => createDomainContext({ ...env, TIME_ZONE: "Asia/Tokyo" }, now);

export async function makeAgent(name = "agent-1"): Promise<AgentActor & { token: string }> {
  const a = await createAgent(makeCtx(), name);
  return { type: "agent", id: a.id, token: a.token };
}

export const makeProject = (name = "P1", status?: "active" | "someday") =>
  createProject(makeCtx(), { name, completionCondition: `${name} が終わっている`, status });
