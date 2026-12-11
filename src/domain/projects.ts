import { and, eq, inArray } from "drizzle-orm";
import { project, task, type Project, type ProjectStatus, type TaskStatus } from "../db/schema";
import { newId, type DomainContext } from "./context";
import { DomainError, translateConstraintErrors } from "./errors";

export const listProjects = (ctx: DomainContext) =>
  ctx.db.select().from(project).orderBy(project.createdAt);

export async function getProjectOrThrow(ctx: DomainContext, id: string): Promise<Project> {
  const found = await ctx.db.query.project.findFirst({ where: eq(project.id, id) });
  if (!found) throw new DomainError("not_found", `プロジェクトが見つかりません: ${id}`);
  return found;
}

export type CreateProjectInput = {
  name: string;
  completionCondition: string;
  description?: string | null;
  status?: ProjectStatus;
};

export async function createProject(ctx: DomainContext, input: CreateProjectInput) {
  const now = ctx.now.toISOString();
  const [created] = await translateConstraintErrors(() =>
    ctx.db
      .insert(project)
      .values({
        id: newId(),
        name: input.name,
        completionCondition: input.completionCondition,
        description: input.description ?? null,
        status: input.status ?? "active",
        isDefault: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
  );
  return created!;
}

export type UpdateProjectInput = Partial<CreateProjectInput>;

export async function updateProject(ctx: DomainContext, id: string, input: UpdateProjectInput) {
  const current = await getProjectOrThrow(ctx, id);
  if (current.isDefault && (input.status !== undefined || input.completionCondition !== undefined)) {
    throw new DomainError("validation", "既定プロジェクトの状態・完了条件は変更できません");
  }
  if (input.status === "paused" && current.status !== "paused") {
    await assertNoNextAction(ctx, id);
  }
  const [updated] = await translateConstraintErrors(() =>
    ctx.db
      .update(project)
      .set({ ...input, updatedAt: ctx.now.toISOString() })
      .where(eq(project.id, id))
      .returning(),
  );
  return updated!;
}

// 一時停止(paused): 終わってはいないが、いまは次の一手を持たないプロジェクト。止まったプロジェクトの警告に含めない。
// 次の一手(next / standby / doing)ができた時点で進行中(active)に戻る
export const RESUMING_TASK_STATUSES: readonly TaskStatus[] = ["next", "standby", "doing"];
// 一時停止にできないタスクの状態。次の一手と、レビュー待ちで動いているもの
const BLOCKING_PAUSE: TaskStatus[] = ["next", "standby", "doing", "in_review"];

async function assertNoNextAction(ctx: DomainContext, projectId: string) {
  const found = await ctx.db
    .select({ id: task.id })
    .from(task)
    .where(and(eq(task.projectId, projectId), inArray(task.status, BLOCKING_PAUSE)))
    .limit(1);
  if (found.length > 0) {
    throw new DomainError(
      "validation",
      "次の一手(次・エージェント待ち・作業中・レビュー待ち)のタスクが残っているため、一時停止にできません",
    );
  }
}

// タスクが次の一手になったら、所属する一時停止中のプロジェクトを進行中に戻す。
// タスクを書き込む操作の最後に実行する(タスクが次の一手でなければ何もしない)
export function resumeProjectOf(ctx: DomainContext, taskId: string) {
  return ctx.db
    .update(project)
    .set({ status: "active", updatedAt: ctx.now.toISOString() })
    .where(
      and(
        eq(project.status, "paused"),
        inArray(
          project.id,
          ctx.db
            .select({ id: task.projectId })
            .from(task)
            .where(and(eq(task.id, taskId), inArray(task.status, [...RESUMING_TASK_STATUSES]))),
        ),
      ),
    );
}
