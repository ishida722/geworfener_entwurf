import { and, eq } from "drizzle-orm";
import { comment, project, task, taskEvent, type Task, type TaskStatus } from "../db/schema";
import { USER_ID, type Actor } from "./actor";
import { newId, type DomainContext } from "./context";
import { DomainError, translateConstraintErrors } from "./errors";
import { resumeProjectOf } from "./projects";
import { bottomPosition, getTaskOrThrow, transitionTask } from "./transitions";

export type CreateTaskInput = {
  title: string;
  projectId?: string | null;
  // 人間は整理済みのタスクを直接 later / next で作れる。エージェントは inbox のみ
  status?: Extract<TaskStatus, "inbox" | "later" | "next">;
  dueOn?: string | null;
  scheduledOn?: string | null;
  // 起票と同時に残す詳細。最初のコメントとして保存する
  body?: string;
};

export async function createTask(
  ctx: DomainContext,
  actor: Actor,
  input: CreateTaskInput,
): Promise<Task> {
  const status = input.status ?? "inbox";
  if (actor.type === "agent" && status !== "inbox") {
    throw new DomainError("forbidden", "エージェントが作れるのは inbox のタスクのみです");
  }
  const projectId = input.projectId ?? null;
  if (status !== "inbox" && projectId === null) {
    throw new DomainError("validation", "inbox 以外ではプロジェクトの指定が必要です");
  }
  if (projectId !== null) await assertProjectExists(ctx, projectId);

  const now = ctx.now.toISOString();
  const position = await bottomPosition(ctx);
  const row: Task = {
    id: newId(),
    title: input.title,
    projectId,
    status,
    assigneeType: "user",
    assigneeId: USER_ID,
    dueOn: input.dueOn ?? null,
    scheduledOn: input.scheduledOn ?? null,
    completedAt: null,
    position,
    createdAt: now,
    updatedAt: now,
  };
  const body = input.body?.trim();
  await translateConstraintErrors(() =>
    ctx.db.batch([
      ctx.db.insert(task).values(row),
      ctx.db.insert(taskEvent).values({
        id: newId(),
        taskId: row.id,
        fromStatus: null,
        toStatus: status,
        actorType: actor.type,
        actorId: actor.id,
        createdAt: now,
      }),
      ...(body
        ? [
            ctx.db.insert(comment).values({
              id: newId(),
              taskId: row.id,
              authorType: actor.type,
              authorId: actor.id,
              body,
              createdAt: now,
            }),
          ]
        : []),
      resumeProjectOf(ctx, row.id),
    ]),
  );
  return row;
}

export type UpdateTaskInput = {
  title?: string;
  projectId?: string | null;
  dueOn?: string | null;
  scheduledOn?: string | null;
};

// 状態以外の属性の更新。状態は transitionTask で変える
export async function updateTask(
  ctx: DomainContext,
  taskId: string,
  input: UpdateTaskInput,
): Promise<Task> {
  const current = await getTaskOrThrow(ctx, taskId);
  if (input.projectId === null && current.status !== "inbox" && current.status !== "dropped") {
    throw new DomainError("validation", "inbox 以外ではプロジェクトを外せません");
  }
  if (input.projectId) await assertProjectExists(ctx, input.projectId);

  // 次の一手を一時停止中のプロジェクトに移したときも、プロジェクトを進行中に戻す
  const [[updated]] = await translateConstraintErrors(() =>
    ctx.db.batch([
      ctx.db
        .update(task)
        .set({ ...input, updatedAt: ctx.now.toISOString() })
        .where(eq(task.id, taskId))
        .returning(),
      resumeProjectOf(ctx, taskId),
    ]),
  );
  return updated!;
}

// 属性と状態をまとめて変更する(MCP の update_task 用)。属性を先に変え、そのあと状態を遷移させる。
// inbox のタスクにプロジェクトを付けて next にする、といった整理を 1 回でできる
export async function editTask(
  ctx: DomainContext,
  actor: Actor,
  taskId: string,
  input: UpdateTaskInput & { status?: TaskStatus },
): Promise<Task> {
  const { status, ...fields } = input;
  let current = await getTaskOrThrow(ctx, taskId);
  if (Object.values(fields).some((v) => v !== undefined)) {
    current = await updateTask(ctx, taskId, fields);
  }
  if (status && status !== current.status) {
    current = await transitionTask(ctx, actor, taskId, status);
  }
  return current;
}

export async function getTaskDetail(ctx: DomainContext, taskId: string) {
  const t = await getTaskOrThrow(ctx, taskId);
  const [comments, events] = await Promise.all([
    ctx.db.select().from(comment).where(eq(comment.taskId, taskId)).orderBy(comment.createdAt),
    ctx.db.select().from(taskEvent).where(eq(taskEvent.taskId, taskId)).orderBy(taskEvent.createdAt),
  ]);
  return { ...t, comments, events };
}

export async function addComment(
  ctx: DomainContext,
  actor: Actor,
  taskId: string,
  body: string,
) {
  // 担当に関係なく、人間もエージェントもどのタスクにもコメントできる
  await getTaskOrThrow(ctx, taskId);
  const [created] = await ctx.db
    .insert(comment)
    .values({
      id: newId(),
      taskId,
      authorType: actor.type,
      authorId: actor.id,
      body,
      createdAt: ctx.now.toISOString(),
    })
    .returning();
  return created!;
}

// コメントの編集・削除は書いた本人だけができる
async function getOwnCommentOrThrow(ctx: DomainContext, actor: Actor, taskId: string, commentId: string) {
  const found = await ctx.db.query.comment.findFirst({
    where: and(eq(comment.id, commentId), eq(comment.taskId, taskId)),
  });
  if (!found) throw new DomainError("not_found", `コメントが見つかりません: ${commentId}`);
  if (found.authorType !== actor.type || found.authorId !== actor.id) {
    throw new DomainError("forbidden", "自分のコメントのみ編集・削除できます");
  }
  return found;
}

export async function updateComment(
  ctx: DomainContext,
  actor: Actor,
  taskId: string,
  commentId: string,
  body: string,
) {
  await getOwnCommentOrThrow(ctx, actor, taskId, commentId);
  const [updated] = await ctx.db
    .update(comment)
    .set({ body, updatedAt: ctx.now.toISOString() })
    .where(eq(comment.id, commentId))
    .returning();
  return updated!;
}

export async function deleteComment(ctx: DomainContext, actor: Actor, taskId: string, commentId: string) {
  await getOwnCommentOrThrow(ctx, actor, taskId, commentId);
  await ctx.db.delete(comment).where(eq(comment.id, commentId));
}

async function assertProjectExists(ctx: DomainContext, projectId: string) {
  const p = await ctx.db.query.project.findFirst({ where: eq(project.id, projectId) });
  if (!p) throw new DomainError("not_found", `プロジェクトが見つかりません: ${projectId}`);
}
