import { and, desc, eq, exists, getTableColumns, inArray, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { comment, project, task, type TaskStatus } from "../db/schema";
import type { AgentActor } from "./actor";
import type { DomainContext } from "./context";
import { fetchableBy, TASK_ORDER } from "./transitions";

const withProject = { ...getTableColumns(task), projectName: project.name };

function tasksWhere(ctx: DomainContext, where: SQL | undefined) {
  return ctx.db
    .select(withProject)
    .from(task)
    .leftJoin(project, eq(task.projectId, project.id))
    .where(where)
    .orderBy(...TASK_ORDER);
}

const activeProject = eq(project.status, "active");

// 4.1 全プロジェクト横断の next
export const nextView = (ctx: DomainContext) =>
  tasksWhere(ctx, and(eq(task.status, "next"), activeProject));

// 4.2 プロジェクトビュー。dropped も終わったものとして除く
export const projectView = (ctx: DomainContext, projectId: string) =>
  tasksWhere(ctx, and(eq(task.projectId, projectId), ne(task.status, "done"), ne(task.status, "dropped")));

// 4.3 人間のビュー: 次に動くのが人間のもの
export const humanView = (ctx: DomainContext) =>
  tasksWhere(
    ctx,
    and(
      activeProject,
      or(
        and(eq(task.assigneeType, "user"), inArray(task.status, ["next", "doing"])),
        and(eq(task.assigneeType, "agent"), eq(task.status, "in_review")),
      ),
    ),
  );

// 4.4 今日のビュー: 過ぎた実行日も含める
export const todayView = (ctx: DomainContext) =>
  tasksWhere(
    ctx,
    and(activeProject, lte(task.scheduledOn, ctx.today), inArray(task.status, ["next", "doing"])),
  );

export const inboxView = (ctx: DomainContext) => tasksWhere(ctx, eq(task.status, "inbox"));

export const inReviewView = (ctx: DomainContext) => tasksWhere(ctx, eq(task.status, "in_review"));

// 6章 エージェントのフェッチ条件
export const standbyViewFor = (ctx: DomainContext, agent: AgentActor) =>
  tasksWhere(ctx, fetchableBy(ctx, agent));

export type SearchTasksInput = {
  // 省略時はすべての状態
  statuses?: TaskStatus[];
  // プロジェクト ID。null を渡すとプロジェクト未定のものだけ
  projectId?: string | null;
  // タイトルとコメント本文から探すキーワード(部分一致、大文字小文字は区別しない)
  query?: string;
  limit?: number;
};

export const SEARCH_LIMIT_MAX = 200;

// 状態・プロジェクト・キーワードでタスクを探す。新しく更新されたものから返す
export function searchTasks(ctx: DomainContext, input: SearchTasksInput) {
  const conditions: SQL[] = [];
  if (input.statuses?.length) conditions.push(inArray(task.status, input.statuses));
  if (input.projectId === null) conditions.push(isNull(task.projectId));
  else if (input.projectId !== undefined) conditions.push(eq(task.projectId, input.projectId));
  const query = input.query?.trim();
  if (query) {
    const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const matches = (column: typeof task.title | typeof comment.body) => sql`${column} LIKE ${pattern} ESCAPE '\\'`;
    conditions.push(
      or(
        matches(task.title),
        exists(ctx.db.select({ id: comment.id }).from(comment).where(and(eq(comment.taskId, task.id), matches(comment.body)))),
      )!,
    );
  }
  const limit = Math.min(Math.max(input.limit ?? 50, 1), SEARCH_LIMIT_MAX);
  return ctx.db
    .select(withProject)
    .from(task)
    .leftJoin(project, eq(task.projectId, project.id))
    .where(and(...conditions))
    .orderBy(desc(task.updatedAt))
    .limit(limit);
}
