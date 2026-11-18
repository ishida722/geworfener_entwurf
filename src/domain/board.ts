import { and, eq, getTableColumns, gte, inArray, or } from "drizzle-orm";
import { project, task, type Task, type TaskStatus } from "../db/schema";
import type { Actor } from "./actor";
import type { DomainContext } from "./context";
import { DomainError } from "./errors";
import { getTaskOrThrow, TASK_ORDER, transitionTask } from "./transitions";

// ボードに並べる状態。inbox も並べ、見ながら整理できるようにする
export const BOARD_STATUSES = ["inbox", "later", "next", "standby", "doing", "in_review", "done"] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];

// 完了の列に出す期間
const DONE_DAYS = 7;

// プロジェクト横断のボード。inbox(プロジェクト未定を含む)と、active なプロジェクトのタスクを優先順位の順で返す
export function boardView(ctx: DomainContext) {
  const doneSince = new Date(ctx.now.getTime() - DONE_DAYS * 24 * 60 * 60 * 1000).toISOString();
  return ctx.db
    .select({ ...getTableColumns(task), projectName: project.name })
    .from(task)
    .leftJoin(project, eq(task.projectId, project.id))
    .where(
      or(
        eq(task.status, "inbox"),
        and(
          eq(project.status, "active"),
          or(
            inArray(task.status, ["later", "next", "standby", "doing", "in_review"]),
            and(eq(task.status, "done"), gte(task.completedAt, doneSince)),
          ),
        ),
      ),
    )
    .orderBy(...TASK_ORDER);
}

export type MoveTaskInput = {
  // 移動先の状態。省略時は同じ列の中での並び替え
  to?: TaskStatus;
  // 移動先で直前・直後に来るタスク。どちらもなければ列の末尾
  prevId?: string | null;
  nextId?: string | null;
  // inbox から出すときの所属プロジェクト
  projectId?: string;
};

// 並び順の間隔がこれより狭くなったら振り直す
const MIN_GAP = 1e-6;

// ボードでのカードの移動。状態の変更は通常の状態遷移と同じルールで行う
export async function moveTask(
  ctx: DomainContext,
  actor: Actor,
  taskId: string,
  input: MoveTaskInput,
): Promise<Task> {
  let current = await getTaskOrThrow(ctx, taskId);
  const target = input.to ?? current.status;
  if (input.prevId === taskId || input.nextId === taskId) {
    throw new DomainError("validation", "移動するタスク自身を基準にはできません");
  }
  // 遷移の前に基準のタスクを検証し、不正な入力で状態だけ変わるのを防ぐ
  await loadNeighbors(ctx, input, target);

  if (target !== current.status) {
    current = await transitionTask(ctx, actor, taskId, target, { projectId: input.projectId });
  }

  let { prev, next } = await loadNeighbors(ctx, input, target);
  if (prev && next && next.position - prev.position < MIN_GAP) {
    await renumberPositions(ctx);
    ({ prev, next } = await loadNeighbors(ctx, input, target));
  }

  const position =
    prev && next
      ? (prev.position + next.position) / 2
      : prev
        ? prev.position + 1
        : next
          ? next.position - 1
          : current.position;

  const [updated] = await ctx.db
    .update(task)
    .set({ position, updatedAt: ctx.now.toISOString() })
    .where(eq(task.id, taskId))
    .returning();
  return updated!;
}

async function loadNeighbors(ctx: DomainContext, input: MoveTaskInput, target: TaskStatus) {
  const load = async (id: string | null | undefined) => {
    if (!id) return undefined;
    const t = await getTaskOrThrow(ctx, id);
    if (t.status !== target) {
      throw new DomainError("validation", "基準のタスクが移動先の列にありません。再取得してください");
    }
    return t;
  };
  const [prev, next] = await Promise.all([load(input.prevId), load(input.nextId)]);
  if (prev && next && prev.position > next.position) {
    throw new DomainError("validation", "基準のタスクの順序が逆です。再取得してください");
  }
  return { prev, next };
}

// 全タスクの並び順を 1, 2, 3, ... に振り直す(相対順は保つ)
async function renumberPositions(ctx: DomainContext) {
  await ctx.d1
    .prepare(
      `UPDATE task SET position = ranked.rn
       FROM (SELECT id, ROW_NUMBER() OVER (ORDER BY position, created_at) AS rn FROM task) AS ranked
       WHERE task.id = ranked.id`,
    )
    .run();
}
