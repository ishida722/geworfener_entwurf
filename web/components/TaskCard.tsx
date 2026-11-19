import { useTransition, type TaskWithProject } from "../api";
import { shortDate, STATUS_LABEL, todayString } from "../labels";
import { useOpenTask } from "./TaskDrawer";
import { Badge, Button } from "./ui";

// 次に動くのが人間かエージェントか。in_review は人間側(仕様 4.3)
export const movesNext = (t: TaskWithProject) =>
  t.assigneeType === "agent" && (t.status === "standby" || t.status === "doing") ? "agent" : "user";

export function TaskCard({ task, showProject = true }: { task: TaskWithProject; showProject?: boolean }) {
  const openTask = useOpenTask();
  const transition = useTransition();
  const today = todayString();
  const side = movesNext(task);

  const primary =
    task.assigneeType === "user" && (task.status === "next" || task.status === "later")
      ? { label: "着手", to: "doing" as const }
      : task.assigneeType === "user" && task.status === "doing"
        ? { label: "完了", to: "done" as const }
        : null;

  // 後で / 次 からも直接完了にできる
  const quickDone = task.assigneeType === "user" && (task.status === "later" || task.status === "next");

  return (
    <div
      className={`group flex items-center gap-3 rounded-lg border border-line bg-surface py-2.5 pr-2.5 pl-3 shadow-[0_1px_0_rgba(0,0,0,0.02)] border-l-[3px] ${side === "agent" ? "border-l-agent" : "border-l-user"}`}
    >
      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => openTask(task.id)}>
        <div className="truncate text-[15px] leading-snug">{task.title}</div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
          {showProject && task.projectName && <span className="truncate">{task.projectName}</span>}
          {task.status !== "next" && <Badge tone={side}>{STATUS_LABEL[task.status]}</Badge>}
          {task.assigneeType === "agent" && task.status !== "in_review" && <Badge tone="agent">エージェント</Badge>}
          {task.scheduledOn && (
            <Badge tone={task.scheduledOn < today ? "warn" : "neutral"}>予定 {shortDate(task.scheduledOn)}</Badge>
          )}
          {task.dueOn && <Badge tone={task.dueOn <= today ? "warn" : "neutral"}>締切 {shortDate(task.dueOn)}</Badge>}
        </div>
      </button>
      {quickDone && (
        <Button
          size="sm"
          variant="ghost"
          disabled={transition.isPending}
          onClick={() => transition.mutate({ id: task.id, to: "done" })}
        >
          完了
        </Button>
      )}
      {primary && (
        <Button
          size="sm"
          variant={primary.to === "done" ? "primary" : "secondary"}
          disabled={transition.isPending}
          onClick={() => transition.mutate({ id: task.id, to: primary.to })}
        >
          {primary.label}
        </Button>
      )}
      {task.status === "in_review" && (
        <Button size="sm" variant="primary" onClick={() => openTask(task.id)}>
          レビュー
        </Button>
      )}
    </div>
  );
}

export function TaskList({ tasks, showProject }: { tasks: TaskWithProject[]; showProject?: boolean }) {
  return (
    <div className="space-y-1.5">
      {tasks.map((t) => (
        <TaskCard key={t.id} task={t} showProject={showProject} />
      ))}
    </div>
  );
}
