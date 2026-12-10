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
  ctx.db
    .select({ id: agent.id, name: agent.name, accessSubject: agent.accessSubject, createdAt: agent.createdAt })
    .from(agent);

// Cloudflare Access(Managed OAuth)を通った MCP クライアントのエージェント。利用者ごとに初回に自動登録する。
// トークンは発行しない(Access が認証するので Bearer は使わない)
export async function findOrCreateAccessAgent(ctx: DomainContext, subject: string): Promise<AgentActor> {
  const find = () => ctx.db.query.agent.findFirst({ where: eq(agent.accessSubject, subject) });
  const found = await find();
  if (found) return { type: "agent", id: found.id };
  // 同時に初回接続しても 1 件にする
  await ctx.db
    .insert(agent)
    .values({
      id: newId(),
      name: `${subject} (Access)`,
      tokenHash: await sha256Hex(randomToken()),
      accessSubject: subject,
      createdAt: ctx.now.toISOString(),
    })
    .onConflictDoNothing({ target: agent.accessSubject });
  const created = await find();
  return { type: "agent", id: created!.id };
}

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
