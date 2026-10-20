import { eq } from "drizzle-orm";
import { agent } from "../db/schema";
import type { AgentActor } from "./actor";
import { newId, type DomainContext } from "./context";

// トークンは発行時に一度だけ返し、DB にはハッシュのみ保存する
export async function createAgent(ctx: DomainContext, name: string) {
  const token = randomToken();
  const id = newId();
  await ctx.db.insert(agent).values({
    id,
    name,
    tokenHash: await sha256Hex(token),
    createdAt: ctx.now.toISOString(),
  });
  return { id, name, token };
}

export const listAgents = (ctx: DomainContext) =>
  ctx.db.select({ id: agent.id, name: agent.name, createdAt: agent.createdAt }).from(agent);

export async function authenticateAgent(
  ctx: DomainContext,
  token: string,
): Promise<AgentActor | undefined> {
  const found = await ctx.db.query.agent.findFirst({
    where: eq(agent.tokenHash, await sha256Hex(token)),
  });
  return found ? { type: "agent", id: found.id } : undefined;
}

function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

async function sha256Hex(s: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
