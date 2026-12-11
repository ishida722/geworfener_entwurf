import { and, eq, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { project, task, type Task, type TaskStatus } from "../db/schema";
import { USER_ID, type Actor, type AgentActor } from "./actor";
import { newId, type DomainContext } from "./context";
import { DomainError, translateConstraintErrors } from "./errors";
import { resumeProjectOf } from "./projects";
import { findRule } from "./rules";

export { findRule, TRANSITIONS } from "./rules";

export type TransitionOptions = {
  // inbox から出すときの所属プロジェクト
  projectId?: string;
  // standby にするときの担当エージェント。省略時は現在の担当を維持(なければ誰でも取得可)
  agentId?: string | null;
  comment?: string;
};

type TaskPatch = Partial<
  Pick<Task, "projectId" | "assigneeType" | "assigneeId" | "completedAt">
>;

// 遷移の可否を判定し、状態と一緒に更新する列を返す。DB には触れない
export function planTransition(
  current: Task,
  to: TaskStatus,
  actor: Actor,
  opts: TransitionOptions,
  now: Date,
): TaskPatch {
  const from = current.status;
  const rule = findRule(from, to);
  if (!rule) {
    // claim せずにレビューに出そうとしたとき。原因が分かるように取得の手順を示す
    const hint = from === "standby" && to === "in_review" ? "。先に claim_task で取得してください(standby → doing)" : "";
    throw new DomainError("invalid_transition", `${from} → ${to} は許可されていません${hint}`);
  }
  if (!rule.actors.includes(actor.type)) {
    throw new DomainError("forbidden", `${from} → ${to} は ${actor.type} には許可されていません`);
  }
  // エージェントが作業中のタスク(standby / doing / in_review)は、割り当てられた本人だけが動かせる。
  // 整理(inbox / later / next の間)は担当に関係なくできる
  if (actor.type === "agent" && (from === "standby" || from === "doing" || from === "in_review")) {
    assertAssignedTo(current, actor);
  }
  if (from === "standby" && to === "doing") {
    throw new DomainError("invalid_transition", "standby → doing は claimTask で行います");
  }
  if (from === "in_review" && to === "standby" && !opts.comment?.trim()) {
    throw new DomainError("validation", "差し戻しにはコメントが必要です");
  }
  if (opts.projectId !== undefined && from !== "inbox") {
    throw new DomainError("validation", "projectId を遷移と同時に指定できるのは inbox からのみです");
  }
  if (opts.agentId !== undefined && to !== "standby") {
    throw new DomainError("validation", "agentId を指定できるのは standby への遷移のみです");
  }

  const patch: TaskPatch = {};

  const projectId = opts.projectId ?? current.projectId;
  if (to !== "inbox" && to !== "dropped" && projectId === null) {
    throw new DomainError("validation", "inbox 以外ではプロジェクトの指定が必要です");
  }
  if (opts.projectId !== undefined) patch.projectId = opts.projectId;

  if (to === "standby") {
    patch.assigneeType = "agent";
    patch.assigneeId =
      opts.agentId !== undefined
        ? opts.agentId
        : current.assigneeType === "agent"
          ? current.assigneeId
          : null;
  } else if (to === "inbox" || to === "later" || to === "next" || (to === "doing" && actor.type === "user")) {
    patch.assigneeType = "user";
    patch.assigneeId = USER_ID;
  }

  patch.completedAt = to === "done" ? now.toISOString() : null;
  return patch;
}

function assertAssignedTo(t: Task, agent: AgentActor) {
  if (t.assigneeType !== "agent" || t.assigneeId !== agent.id) {
    throw new DomainError("forbidden", "このタスクは自分に割り当てられていません");
  }
}

export async function getTaskOrThrow(ctx: DomainContext, taskId: string): Promise<Task> {
  const found = await ctx.db.query.task.findFirst({ where: eq(task.id, taskId) });
  if (!found) throw new DomainError("not_found", `タスクが見つかりません: ${taskId}`);
  return found;
}

export async function transitionTask(
  ctx: DomainContext,
  actor: Actor,
  taskId: string,
  to: TaskStatus,
  opts: TransitionOptions = {},
): Promise<Task> {
  const current = await getTaskOrThrow(ctx, taskId);
  const patch = planTransition(current, to, actor, opts, ctx.now);
  if (opts.projectId !== undefined) {
    const p = await ctx.db.query.project.findFirst({ where: eq(project.id, opts.projectId) });
    if (!p) throw new DomainError("not_found", `プロジェクトが見つかりません: ${opts.projectId}`);
  }
  const updated = await applyTransition(ctx, actor, current, to, patch, opts.comment);
  if (!updated) {
    throw new DomainError("conflict", "タスクの状態が他の操作で変更されました。再取得してください");
  }
  return updated;
}

export type ClaimOptions = {
  // 実行予定日を守るか。taskId を指定した取得では予定日前でも取得でき、先頭を取る取得では守る
  respectSchedule?: boolean;
};

// エージェントによる取得。条件付き更新で二重取得を防ぐ
export async function claimTask(
  ctx: DomainContext,
  agent: AgentActor,
  taskId: string,
  opts: ClaimOptions = {},
): Promise<Task> {
  const current = await getTaskOrThrow(ctx, taskId);
  const claimed = await applyTransition(
    ctx,
    agent,
    current,
    "doing",
    { assigneeType: "agent", assigneeId: agent.id, completedAt: null },
    undefined,
    claimableBy(ctx, agent, opts),
  );
  if (!claimed) throw await claimFailure(ctx, agent, taskId, opts);
  return claimed;
}

// 取得できなかった理由を調べてエラーにする。どの条件に当たったかをエージェントが読めるようにする
async function claimFailure(
  ctx: DomainContext,
  agent: AgentActor,
  taskId: string,
  opts: ClaimOptions,
): Promise<DomainError> {
  const t = await getTaskOrThrow(ctx, taskId);
  if (t.status !== "standby") {
    if (t.status === "doing" && t.assigneeType === "agent") {
      return new DomainError(
        "conflict",
        t.assigneeId === agent.id
          ? "このタスクはすでに自分が取得しています(doing)"
          : "このタスクは他のエージェントが取得済みです(doing)",
      );
    }
    return new DomainError("conflict", `standby ではないため取得できません(現在の状態: ${t.status})`);
  }
  if (t.assigneeType !== "agent" || (t.assigneeId !== null && t.assigneeId !== agent.id)) {
    return new DomainError("forbidden", "このタスクは他のエージェントに割り当てられています");
  }
  if (opts.respectSchedule && t.scheduledOn !== null && t.scheduledOn > ctx.today) {
    return new DomainError(
      "conflict",
      `実行予定日(${t.scheduledOn})より前のため取得できません。taskId を指定して claim すると取得できます`,
    );
  }
  const p = t.projectId ? await ctx.db.query.project.findFirst({ where: eq(project.id, t.projectId) }) : undefined;
  if (p?.status !== "active") {
    return new DomainError(
      "conflict",
      `プロジェクトが進行中(active)ではないため取得できません(現在: ${p?.status ?? "未設定"})`,
    );
  }
  // 条件はすべて満たしているので、取得の直前に他の操作と競合した
  return new DomainError("conflict", "タスクの状態が他の操作で変更されました。再取得してください");
}

// list_standby と taskId 省略の取得に使う条件(6章のフェッチ条件 + 担当エージェントの絞り込み)
export function fetchableBy(ctx: DomainContext, agent: AgentActor): SQL {
  return claimableBy(ctx, agent, { respectSchedule: true });
}

function claimableBy(ctx: DomainContext, agent: AgentActor, opts: ClaimOptions): SQL {
  return and(
    eq(task.status, "standby"),
    eq(task.assigneeType, "agent"),
    or(isNull(task.assigneeId), eq(task.assigneeId, agent.id)),
    opts.respectSchedule ? or(isNull(task.scheduledOn), lte(task.scheduledOn, ctx.today)) : undefined,
    inArray(
      task.projectId,
      ctx.db.select({ id: project.id }).from(project).where(eq(project.status, "active")),
    ),
  )!;
}

async function applyTransition(
  ctx: DomainContext,
  actor: Actor,
  current: Task,
  to: TaskStatus,
  patch: TaskPatch,
  comment: string | undefined,
  extraWhere?: SQL,
): Promise<Task | undefined> {
  const now = ctx.now.toISOString();
  const { db, d1 } = ctx;
  const update = db
    .update(task)
    .set({ ...patch, status: to, position: BOTTOM_POSITION, updatedAt: now })
    .where(and(eq(task.id, current.id), eq(task.status, current.status), extraWhere))
    .toSQL();
  // 更新が1行に当たったときだけ後続の INSERT が効くよう changes() で連鎖させる。
  // batch は1トランザクションで実行される。drizzle の batch は生 SQL を混ぜられないため D1 を直接使う
  const statements = [
    d1.prepare(update.sql).bind(...update.params),
    d1
      .prepare(
        `INSERT INTO task_event (id, task_id, from_status, to_status, actor_type, actor_id, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
      )
      .bind(newId(), current.id, current.status, to, actor.type, actor.id, now),
  ];
  if (comment?.trim()) {
    statements.push(
      d1
        .prepare(
          `INSERT INTO comment (id, task_id, author_type, author_id, body, created_at)
           SELECT ?, ?, ?, ?, ?, ? WHERE changes() = 1`,
        )
        .bind(newId(), current.id, actor.type, actor.id, comment, now),
    );
  }
  // 次の一手になったら、一時停止中のプロジェクトを進行中に戻す。遷移しなかったときはタスクの状態が
  // 変わらないので、ここでは何も起きない(一時停止中のプロジェクトに次の一手は残っていない)
  const resume = resumeProjectOf(ctx, current.id).toSQL();
  statements.push(d1.prepare(resume.sql).bind(...resume.params));
  const [result] = await translateConstraintErrors(() => d1.batch(statements));
  if (result?.meta.changes !== 1) return undefined;
  return getTaskOrThrow(ctx, current.id);
}

// 取得可能なタスクのうち先頭のものを取得する。他のエージェントと競合したら次を試す
export async function claimNextTask(
  ctx: DomainContext,
  agent: AgentActor,
): Promise<Task | undefined> {
  const candidates = await ctx.db
    .select({ id: task.id })
    .from(task)
    .where(fetchableBy(ctx, agent))
    .orderBy(...TASK_ORDER);
  for (const { id } of candidates) {
    try {
      return await claimTask(ctx, agent, id, { respectSchedule: true });
    } catch (e) {
      // 候補を選んだあとに他の操作で取得条件を外れたものは飛ばす
      if (!(e instanceof DomainError && (e.code === "conflict" || e.code === "forbidden"))) throw e;
    }
  }
  return undefined;
}

// 人間が並べた優先順位の順
export const TASK_ORDER = [task.position, task.createdAt] as const;

// 末尾の並び順。状態が変わったタスクは移動先の列の一番下に置く
export const BOTTOM_POSITION = sql<number>`(SELECT COALESCE(MAX(${task.position}), 0) + 1 FROM ${task})`;

export async function bottomPosition(ctx: DomainContext): Promise<number> {
  const row = await ctx.d1
    .prepare("SELECT COALESCE(MAX(position), 0) + 1 AS position FROM task")
    .first<{ position: number }>();
  return row!.position;
}
