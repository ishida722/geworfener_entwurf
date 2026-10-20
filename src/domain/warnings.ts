import { and, eq, exists, gt, inArray, isNotNull, lt, not, notInArray } from "drizzle-orm";
import { project, task, type ProjectStatus, type TaskStatus } from "../db/schema";
import type { DomainContext } from "./context";

const IN_PROGRESS: TaskStatus[] = ["next", "standby", "doing", "in_review"];
const FINISHED: TaskStatus[] = ["done", "dropped"];
const CLOSED_PROJECT: ProjectStatus[] = ["done", "dropped"];

export async function getWarnings(ctx: DomainContext) {
  const { db } = ctx;
  const [stalledProjects, scheduledAfterDue, overdueSchedule, closedProjectsWithOpenTasks] =
    await Promise.all([
      // 5.1 止まったプロジェクト
      db
        .select()
        .from(project)
        .where(
          and(
            eq(project.status, "active"),
            eq(project.isDefault, false),
            not(
              exists(
                db
                  .select({ id: task.id })
                  .from(task)
                  .where(and(eq(task.projectId, project.id), inArray(task.status, IN_PROGRESS))),
              ),
            ),
          ),
        ),
      // 5.2 締切より後に実行予定
      db
        .select()
        .from(task)
        .where(
          and(
            isNotNull(task.dueOn),
            gt(task.scheduledOn, task.dueOn),
            notInArray(task.status, FINISHED),
          ),
        ),
      // 週次レビュー4: 実行日が過ぎて未完了
      db
        .select()
        .from(task)
        .where(and(lt(task.scheduledOn, ctx.today), notInArray(task.status, FINISHED))),
      // done / dropped にしたのに未完了タスクが残るプロジェクト
      db
        .select()
        .from(project)
        .where(
          and(
            inArray(project.status, CLOSED_PROJECT),
            exists(
              db
                .select({ id: task.id })
                .from(task)
                .where(and(eq(task.projectId, project.id), notInArray(task.status, FINISHED))),
            ),
          ),
        ),
    ]);
  return { stalledProjects, scheduledAfterDue, overdueSchedule, closedProjectsWithOpenTasks };
}
