import { and, eq, getTableColumns, inArray, lte, ne, or, type SQL } from "drizzle-orm";
import { project, task } from "../db/schema";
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
