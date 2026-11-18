import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { nextStatuses } from "../../src/domain/rules";
import {
  useAddComment,
  useDeleteComment,
  useUpdateComment,
  useAgents,
  useTaskDetail,
  useTransition,
  useUpdateTask,
  type TaskStatus,
} from "../api";
import { STATUS_LABEL, timeAgo, transitionLabel } from "../labels";
import { ContextPanel } from "./ContextPanel";
import { ProjectPicker } from "./ProjectPicker";
import { Badge, Button, inputClass, Loading } from "./ui";

const OpenTaskContext = createContext<(id: string) => void>(() => {});
export const useOpenTask = () => useContext(OpenTaskContext);
// 詳細パネルで開いているタスク。カードの強調表示などに使う
const OpenTaskIdContext = createContext<string | null>(null);
export const useOpenTaskId = () => useContext(OpenTaskIdContext);

export function TaskDrawerProvider({ children }: { children: ReactNode }) {
  const [taskId, setTaskId] = useState<string | null>(null);

  useEffect(() => {
    if (!taskId) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setTaskId(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [taskId]);

  return (
    <OpenTaskContext.Provider value={setTaskId}>
      <OpenTaskIdContext.Provider value={taskId}>
        {children}
        {taskId && (
          // 広い画面では背景を覆わず、開いたまま後ろのカードを押して別のタスクに切り替えられるようにする
          <div className="pointer-events-none fixed inset-0 z-30 flex justify-end">
            <button
              type="button"
              aria-label="閉じる"
              className="pointer-events-auto absolute inset-0 bg-black/25 sm:hidden"
              onClick={() => setTaskId(null)}
            />
            <aside className="pointer-events-auto relative flex h-full w-full max-w-lg flex-col overflow-y-auto border-l border-line bg-bg shadow-2xl">
              <TaskDetail key={taskId} id={taskId} onClose={() => setTaskId(null)} />
            </aside>
          </div>
        )}
      </OpenTaskIdContext.Provider>
    </OpenTaskContext.Provider>
  );
}

function TaskDetail({ id, onClose }: { id: string; onClose: () => void }) {
  const { data: task, isLoading } = useTaskDetail(id);
  const { data: agents = [] } = useAgents();
  const update = useUpdateTask();
  const [title, setTitle] = useState("");

  useEffect(() => {
    if (task) setTitle(task.title);
  }, [task?.title]);

  if (isLoading || !task) return <Loading />;

  const agentName = (agentId: string | null) =>
    agentId ? (agents.find((a) => a.id === agentId)?.name ?? "エージェント") : "どのエージェントでも";
  const side = task.assigneeType === "agent" && (task.status === "standby" || task.status === "doing") ? "agent" : "user";

  return (
    <div className="space-y-6 p-4 sm:p-6">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Badge tone={side}>{STATUS_LABEL[task.status]}</Badge>
          {task.assigneeType === "agent" && <Badge tone="agent">{agentName(task.assigneeId)}</Badge>}
        </div>
        <Button variant="ghost" size="sm" onClick={onClose}>
          閉じる
        </Button>
      </div>

      <textarea
        className="w-full resize-none bg-transparent text-xl leading-snug font-semibold outline-none"
        rows={2}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => title.trim() && title !== task.title && update.mutate({ id, title: title.trim() })}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1 sm:col-span-2">
          <span className="text-xs text-muted">プロジェクト</span>
          <ProjectPicker
            value={task.projectId}
            allowEmpty={task.status === "inbox" || task.status === "dropped"}
            onChange={(projectId) => update.mutate({ id, projectId })}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted">実行予定日(いつやるか)</span>
          <input
            type="date"
            className={inputClass}
            value={task.scheduledOn ?? ""}
            onChange={(e) => update.mutate({ id, scheduledOn: e.target.value || null })}
          />
        </label>
        <label className="space-y-1">
          <span className="text-xs text-muted">締切(いつまでに)</span>
          <input
            type="date"
            className={inputClass}
            value={task.dueOn ?? ""}
            onChange={(e) => update.mutate({ id, dueOn: e.target.value || null })}
          />
        </label>
        {task.dueOn && task.scheduledOn && task.scheduledOn > task.dueOn && (
          <p className="text-xs text-warn sm:col-span-2">実行予定日が締切より後になっています</p>
        )}
      </div>

      <Actions task={task} />

      <Comments taskId={id} comments={task.comments} agentName={agentName} />

      <ContextPanel owner="tasks" ownerId={id} projectId={task.projectId} />

      <details className="text-sm">
        <summary className="cursor-pointer text-xs font-semibold tracking-wider text-muted uppercase">履歴</summary>
        <ol className="mt-2 space-y-1 text-xs text-muted">
          {task.events.map((e) => (
            <li key={e.id}>
              {timeAgo(e.createdAt)} ・ {e.fromStatus ? `${STATUS_LABEL[e.fromStatus]} → ` : "作成 → "}
              {STATUS_LABEL[e.toStatus]}({e.actorType === "user" ? "あなた" : agentName(e.actorId)})
            </li>
          ))}
        </ol>
      </details>
    </div>
  );
}

type DetailTask = NonNullable<ReturnType<typeof useTaskDetail>["data"]>;

function Actions({ task }: { task: DetailTask }) {
  const transition = useTransition();
  const { data: agents = [] } = useAgents();
  const [form, setForm] = useState<null | "standby" | "reject">(null);
  const [agentId, setAgentId] = useState<string>("");
  const [comment, setComment] = useState("");

  const targets = nextStatuses(task.status, "user");
  const needsProject = (to: TaskStatus) => task.projectId === null && to !== "dropped" && to !== "inbox";
  const go = (to: TaskStatus, extra: { agentId?: string | null; comment?: string } = {}) =>
    transition.mutate(
      { id: task.id, to, ...extra },
      {
        onSuccess: () => {
          setForm(null);
          setComment("");
        },
      },
    );

  if (targets.length === 0) {
    return task.status === "standby" || task.status === "doing" ? (
      <p className="text-sm text-muted">エージェントが作業します</p>
    ) : null;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {targets
          .filter((to) => to !== "dropped")
          .map((to) => {
            const key = `${task.status}>${to}`;
            const variant = to === "standby" ? "agent" : key === "in_review>done" || to === "done" ? "primary" : "secondary";
            return (
              <Button
                key={to}
                variant={variant}
                disabled={transition.isPending || needsProject(to)}
                onClick={() => {
                  if (to === "standby" && task.status === "in_review") setForm("reject");
                  else if (to === "standby") {
                    setAgentId(task.assigneeType === "agent" ? (task.assigneeId ?? "") : "");
                    setForm("standby");
                  } else go(to);
                }}
              >
                {transitionLabel(task.status, to)}
              </Button>
            );
          })}
        {targets.includes("dropped") && (
          <Button variant="danger" disabled={transition.isPending} onClick={() => go("dropped")}>
            手放す
          </Button>
        )}
      </div>
      {task.projectId === null && <p className="text-xs text-muted">プロジェクトを決めると次の状態に進めます</p>}

      {form === "standby" && (
        <div className="space-y-2 rounded-lg border border-agent/40 bg-agent-soft p-3">
          <select className={inputClass} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
            <option value="">どのエージェントでも</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <textarea
            className={inputClass}
            rows={2}
            placeholder="エージェントへの補足(任意)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setForm(null)}>
              やめる
            </Button>
            <Button
              size="sm"
              variant="agent"
              disabled={transition.isPending}
              onClick={() => go("standby", { agentId: agentId || null, comment: comment || undefined })}
            >
              渡す
            </Button>
          </div>
        </div>
      )}

      {form === "reject" && (
        <div className="space-y-2 rounded-lg border border-line bg-surface p-3">
          <textarea
            className={inputClass}
            rows={3}
            placeholder="直してほしいこと(必須)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setForm(null)}>
              やめる
            </Button>
            <Button
              size="sm"
              variant="agent"
              disabled={!comment.trim() || transition.isPending}
              onClick={() => go("standby", { comment })}
            >
              差し戻す
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

function Comments({
  taskId,
  comments,
  agentName,
}: {
  taskId: string;
  comments: DetailTask["comments"];
  agentName: (id: string | null) => string;
}) {
  const add = useAddComment();
  const [body, setBody] = useState("");

  return (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold tracking-wider text-muted uppercase">コメント</h3>
      {comments.length > 0 && (
        <ul className="space-y-2">
          {comments.map((c) => (
            <CommentItem key={c.id} taskId={taskId} comment={c} agentName={agentName} />
          ))}
        </ul>
      )}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!body.trim() || add.isPending) return;
          add.mutate({ id: taskId, body }, { onSuccess: () => setBody("") });
        }}
      >
        <CommentInput value={body} onChange={setBody} placeholder="コメントを書く" />
        <div className="flex items-center justify-end gap-3">
          <span className="text-xs text-muted">Ctrl+Enter で送信</span>
          <Button type="submit" disabled={!body.trim() || add.isPending}>
            送信
          </Button>
        </div>
      </form>
    </div>
  );
}

// Enter は改行、Ctrl+Enter(Mac は Cmd+Enter も)で送信。変換中の Enter は無視する
function CommentInput({
  value,
  onChange,
  placeholder,
  autoFocus,
  onCancel,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onCancel?: () => void;
}) {
  return (
    <textarea
      className={`${inputClass} resize-y`}
      rows={3}
      placeholder={placeholder}
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          e.currentTarget.form?.requestSubmit();
        } else if (e.key === "Escape" && onCancel) {
          // 詳細パネルを閉じずに編集だけやめる
          e.stopPropagation();
          onCancel();
        }
      }}
    />
  );
}

function CommentItem({
  taskId,
  comment: c,
  agentName,
}: {
  taskId: string;
  comment: DetailTask["comments"][number];
  agentName: (id: string | null) => string;
}) {
  const update = useUpdateComment();
  const remove = useDeleteComment();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(c.body);
  // 画面から操作するのは人間なので、編集・削除できるのは人間のコメントだけ
  const mine = c.authorType === "user";

  return (
    <li
      className={`group rounded-lg px-3 py-2 text-sm ${c.authorType === "agent" ? "bg-agent-soft" : "bg-surface border border-line"}`}
    >
      <div className="mb-0.5 flex items-center justify-between gap-2 text-xs text-muted">
        <span>
          {c.authorType === "user" ? "あなた" : agentName(c.authorId)} ・ {timeAgo(c.createdAt)}
          {c.updatedAt && " ・ 編集済み"}
        </span>
        {mine && !editing && (
          <span className="flex gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(c.body);
                setEditing(true);
              }}
            >
              編集
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={remove.isPending}
              onClick={() => confirm("このコメントを削除しますか?") && remove.mutate({ id: taskId, commentId: c.id })}
            >
              削除
            </Button>
          </span>
        )}
      </div>
      {editing ? (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!draft.trim() || update.isPending) return;
            if (draft === c.body) return setEditing(false);
            update.mutate({ id: taskId, commentId: c.id, body: draft }, { onSuccess: () => setEditing(false) });
          }}
        >
          <CommentInput value={draft} onChange={setDraft} autoFocus onCancel={() => setEditing(false)} />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              やめる
            </Button>
            <Button size="sm" variant="primary" type="submit" disabled={!draft.trim() || update.isPending}>
              保存
            </Button>
          </div>
        </form>
      ) : (
        <p className="whitespace-pre-wrap">{c.body}</p>
      )}
    </li>
  );
}

