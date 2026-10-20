import { and, eq, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { project, task, type Task, type TaskStatus } from "../db/schema";
import { USER_ID, type Actor, type AgentActor } from "./actor";
import { newId, type DomainContext } from "./context";
import { DomainError, translateConstraintErrors } from "./errors";

type ActorType = Actor["type"];

type Rule = { from: TaskStatus; to: TaskStatus; actors: readonly ActorType[] };

const USER_ONLY = ["user"] as const;
const AGENT_ONLY = ["agent"] as const;

// 許可された遷移の一覧。ここにないものはすべて拒否する
export const TRANSITIONS: readonly Rule[] = [
  // 共通
  { from: "inbox", to: "later", actors: USER_ONLY },
  { from: "inbox", to: "next", actors: USER_ONLY },
  { from: "later", to: "next", actors: USER_ONLY },
  { from: "next", to: "later", actors: USER_ONLY },
  // エージェント
  { from: "next", to: "standby", actors: USER_ONLY }, // エージェントに渡す
  { from: "standby", to: "next", actors: USER_ONLY }, // 取り下げ
  { from: "standby", to: "doing", actors: AGENT_ONLY }, // 取得(claimTask 経由)
  { from: "doing", to: "in_review", actors: AGENT_ONLY },
  { from: "doing", to: "standby", actors: ["user", "agent"] }, // 失敗時の差し戻し
  { from: "in_review", to: "done", actors: USER_ONLY },
  { from: "in_review", to: "standby", actors: USER_ONLY }, // レビューNG
  // 人間
  { from: "next", to: "doing", actors: USER_ONLY },
  { from: "doing", to: "next", actors: USER_ONLY }, // 中断
  { from: "doing", to: "done", actors: USER_ONLY },
  { from: "done", to: "next", actors: USER_ONLY }, // 再オープン
  // 手放す・復活
  ...(["inbox", "later", "next", "standby", "doing", "in_review"] as const).map((from) => ({
    from,
    to: "dropped" as const,
    actors: USER_ONLY,
  })),
  { from: "dropped", to: "inbox", actors: USER_ONLY },
];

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

export function findRule(from: TaskStatus, to: TaskStatus): Rule | undefined {
  return TRANSITIONS.find((r) => r.from === from && r.to === to);
}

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
    throw new DomainError("invalid_transition", `${from} → ${to} は許可されていません`);
  }
  if (!rule.actors.includes(actor.type)) {
    throw new DomainError("forbidden", `${from} → ${to} は ${actor.type} には許可されていません`);
  }
  if (actor.type === "agent") {
    assertAssignedTo(current, actor);
  }
  if (from === "standby" && to === "doing") {
    throw new DomainError("invalid_transition", "standby → doing は claimTask で行います");
  }
  if (from === "doing" && to === "done" && current.assigneeType === "agent") {
    throw new DomainError("invalid_transition", "エージェントのタスクはレビュー(in_review)を経由します");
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

// エージェントによる取得。条件付き更新で二重取得を防ぐ
export async function claimTask(
  ctx: DomainContext,
  agent: AgentActor,
  taskId: string,
): Promise<Task> {
  const current = await getTaskOrThrow(ctx, taskId);
  const claimed = await applyTransition(
    ctx,
    agent,
    current,
    "doing",
    { assigneeType: "agent", assigneeId: agent.id, completedAt: null },
    undefined,
    fetchableBy(ctx, agent),
  );
  if (!claimed) {
    throw new DomainError(
      "conflict",
      "取得できません(取得済み、または取得条件を満たしていません)",
    );
  }
  return claimed;
}

// 6章のフェッチ条件 + 担当エージェントの絞り込み
export function fetchableBy(ctx: DomainContext, agent: AgentActor): SQL {
  return and(
    eq(task.status, "standby"),
    eq(task.assigneeType, "agent"),
    or(isNull(task.assigneeId), eq(task.assigneeId, agent.id)),
    or(isNull(task.scheduledOn), lte(task.scheduledOn, ctx.today)),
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
    .set({ ...patch, status: to, updatedAt: now })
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
      return await claimTask(ctx, agent, id);
    } catch (e) {
      if (!(e instanceof DomainError && e.code === "conflict")) throw e;
    }
  }
  return undefined;
}

// 締切 → 実行予定日 → 作成日時 の順。NULL は後ろ
export const TASK_ORDER = [
  sql`${task.dueOn} IS NULL`,
  task.dueOn,
  sql`${task.scheduledOn} IS NULL`,
  task.scheduledOn,
  task.createdAt,
] as const;
