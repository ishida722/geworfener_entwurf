import { and, eq } from "drizzle-orm";
import { context, type ContextKind, type ContextOwnerType } from "../db/schema";
import { newId, type DomainContext } from "./context";
import { DomainError } from "./errors";
import { getProjectOrThrow } from "./projects";
import { getTaskOrThrow } from "./transitions";

// タスク実行時に参照する Context: タスク + 所属プロジェクト。同じ key はタスク側を優先
async function effectiveContexts(ctx: DomainContext, taskId: string) {
  const t = await getTaskOrThrow(ctx, taskId);
  const [taskContexts, projectContexts] = await Promise.all([
    ownedBy(ctx, "task", taskId),
    t.projectId ? ownedBy(ctx, "project", t.projectId) : Promise.resolve([]),
  ]);
  const byKey = new Map(projectContexts.map((c) => [c.key, c]));
  for (const c of taskContexts) byKey.set(c.key, c);
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

const ownedBy = (ctx: DomainContext, ownerType: ContextOwnerType, ownerId: string) =>
  ctx.db
    .select()
    .from(context)
    .where(and(eq(context.ownerType, ownerType), eq(context.ownerId, ownerId)));

// エージェントにはまず key と description の一覧だけを渡す
export async function listTaskContexts(ctx: DomainContext, taskId: string) {
  const all = await effectiveContexts(ctx, taskId);
  return all.map(({ key, kind, description, ownerType }) => ({ key, kind, description, ownerType }));
}

export async function getTaskContext(ctx: DomainContext, taskId: string, key: string) {
  const found = (await effectiveContexts(ctx, taskId)).find((c) => c.key === key);
  if (!found) throw new DomainError("not_found", `Context が見つかりません: ${key}`);
  return found;
}

export const listOwnContexts = ownedBy;

export type PutContextInput = { kind: ContextKind; value: string; description: string };

export async function putContext(
  ctx: DomainContext,
  ownerType: ContextOwnerType,
  ownerId: string,
  key: string,
  input: PutContextInput,
) {
  if (ownerType === "task") await getTaskOrThrow(ctx, ownerId);
  else await getProjectOrThrow(ctx, ownerId);

  const now = ctx.now.toISOString();
  const [saved] = await ctx.db
    .insert(context)
    .values({ id: newId(), ownerType, ownerId, key, ...input, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [context.ownerType, context.ownerId, context.key],
      set: { ...input, updatedAt: now },
    })
    .returning();
  return saved!;
}

export async function deleteContext(
  ctx: DomainContext,
  ownerType: ContextOwnerType,
  ownerId: string,
  key: string,
) {
  const deleted = await ctx.db
    .delete(context)
    .where(and(eq(context.ownerType, ownerType), eq(context.ownerId, ownerId), eq(context.key, key)))
    .returning();
  if (deleted.length === 0) throw new DomainError("not_found", `Context が見つかりません: ${key}`);
}
