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

export type PutContextInput = { kind: Exclude<ContextKind, "file">; value: string; description: string };

// text / url の Context を作成・上書きする。file は uploadContextFile で作る
export async function putContext(
  ctx: DomainContext,
  ownerType: ContextOwnerType,
  ownerId: string,
  key: string,
  input: PutContextInput,
) {
  if ((input.kind as ContextKind) === "file") {
    throw new DomainError("validation", "file の Context はアップロードで作成します");
  }
  return saveContext(ctx, ownerType, ownerId, key, input);
}

// 1ファイルの上限。Workers のリクエストサイズ上限(100MB)より小さくしておく
export const MAX_FILE_BYTES = 50 * 1024 * 1024;

// ファイルを R2 に保存し、それを指す Context(kind: file)を作成・上書きする
export async function uploadContextFile(
  ctx: DomainContext,
  ownerType: ContextOwnerType,
  ownerId: string,
  key: string,
  file: File,
  description: string,
) {
  if (file.size === 0) throw new DomainError("validation", "空のファイルはアップロードできません");
  if (file.size > MAX_FILE_BYTES) {
    throw new DomainError("validation", `ファイルが大きすぎます(上限 ${MAX_FILE_BYTES / 1024 / 1024}MB)`);
  }
  await assertOwnerExists(ctx, ownerType, ownerId);

  // オブジェクトキーの末尾に元のファイル名を残し、value から読めるようにする
  const objectKey = `files/${newId()}/${sanitizeFileName(file.name)}`;
  await ctx.files.put(objectKey, file.stream(), {
    httpMetadata: { contentType: file.type || "application/octet-stream" },
    customMetadata: { fileName: file.name },
  });
  try {
    return await saveContext(ctx, ownerType, ownerId, key, {
      kind: "file",
      value: objectKey,
      description,
    });
  } catch (e) {
    await ctx.files.delete(objectKey);
    throw e;
  }
}

export type ContextFile = { body: ReadableStream; contentType: string; fileName: string; size: number };

// kind: file の Context が指すファイル本体を取り出す
export async function readContextFile(
  ctx: DomainContext,
  found: { key: string; kind: ContextKind; value: string },
): Promise<ContextFile> {
  if (found.kind !== "file") {
    throw new DomainError("validation", `Context ${found.key} はファイルではありません`);
  }
  const object = await ctx.files.get(found.value);
  if (!object) throw new DomainError("not_found", `ファイルが見つかりません: ${found.key}`);
  return {
    body: object.body,
    contentType: object.httpMetadata?.contentType ?? "application/octet-stream",
    fileName: object.customMetadata?.fileName ?? found.value.split("/").pop()!,
    size: object.size,
  };
}

export async function getOwnContext(
  ctx: DomainContext,
  ownerType: ContextOwnerType,
  ownerId: string,
  key: string,
) {
  const found = await ctx.db.query.context.findFirst({
    where: and(eq(context.ownerType, ownerType), eq(context.ownerId, ownerId), eq(context.key, key)),
  });
  if (!found) throw new DomainError("not_found", `Context が見つかりません: ${key}`);
  return found;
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
  await deleteFileOf(ctx, deleted[0]!);
}

type SaveInput = { kind: ContextKind; value: string; description: string };

async function saveContext(
  ctx: DomainContext,
  ownerType: ContextOwnerType,
  ownerId: string,
  key: string,
  input: SaveInput,
) {
  await assertOwnerExists(ctx, ownerType, ownerId);
  const previous = await ctx.db.query.context.findFirst({
    where: and(eq(context.ownerType, ownerType), eq(context.ownerId, ownerId), eq(context.key, key)),
  });

  const now = ctx.now.toISOString();
  const [saved] = await ctx.db
    .insert(context)
    .values({ id: newId(), ownerType, ownerId, key, ...input, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [context.ownerType, context.ownerId, context.key],
      set: { ...input, updatedAt: now },
    })
    .returning();
  // 上書きで参照されなくなったファイルを消す
  if (previous && previous.value !== saved!.value) await deleteFileOf(ctx, previous);
  return saved!;
}

async function deleteFileOf(ctx: DomainContext, c: { kind: ContextKind; value: string }) {
  if (c.kind === "file") await ctx.files.delete(c.value);
}

async function assertOwnerExists(ctx: DomainContext, ownerType: ContextOwnerType, ownerId: string) {
  if (ownerType === "task") await getTaskOrThrow(ctx, ownerId);
  else await getProjectOrThrow(ctx, ownerId);
}

// パス区切りや制御文字を除く。空になったら file にする
function sanitizeFileName(name: string): string {
  const cleaned = name.replace(/[\\/\u0000-\u001f\u007f]/g, "_").trim();
  return cleaned.slice(-200) || "file";
}
