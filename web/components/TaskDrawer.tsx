import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { nextStatuses } from "../../src/domain/rules";
import {
  useAddComment,
  useAgents,
  taskContextFileUrl,
  usePutTaskContext,
  useUploadTaskContextFile,
  useTaskContexts,
  useTaskContextValue,
  useTaskDetail,
  useTransition,
  useUpdateTask,
  type TaskStatus,
} from "../api";
import { STATUS_LABEL, timeAgo, transitionLabel } from "../labels";
import { ProjectPicker } from "./ProjectPicker";
import { Badge, Button, inputClass, Loading } from "./ui";

const OpenTaskContext = createContext<(id: string) => void>(() => {});
export const useOpenTask = () => useContext(OpenTaskContext);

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
      {children}
      {taskId && (
        <div className="fixed inset-0 z-30 flex justify-end">
          <button type="button" aria-label="閉じる" className="absolute inset-0 bg-black/25" onClick={() => setTaskId(null)} />
          <aside className="relative flex h-full w-full max-w-lg flex-col overflow-y-auto bg-bg shadow-2xl">
            <TaskDetail key={taskId} id={taskId} onClose={() => setTaskId(null)} />
          </aside>
        </div>
      )}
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

      <Contexts taskId={id} />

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

  const targets = nextStatuses(task.status, "user").filter(
    // エージェントのタスクはレビューを経由する
    (to) => !(task.status === "doing" && to === "done" && task.assigneeType === "agent"),
  );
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
            <li
              key={c.id}
              className={`rounded-lg px-3 py-2 text-sm ${c.authorType === "agent" ? "bg-agent-soft" : "bg-surface border border-line"}`}
            >
              <div className="mb-0.5 text-xs text-muted">
                {c.authorType === "user" ? "あなた" : agentName(c.authorId)} ・ {timeAgo(c.createdAt)}
              </div>
              <p className="whitespace-pre-wrap">{c.body}</p>
            </li>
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
        <textarea
          className={`${inputClass} resize-y`}
          rows={3}
          placeholder="コメントを書く"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            // Enter は改行、Ctrl+Enter(Mac は Cmd+Enter も)で送信。変換中の Enter は無視する
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.currentTarget.form?.requestSubmit();
            }
          }}
        />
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

function Contexts({ taskId }: { taskId: string }) {
  const { data: contexts = [] } = useTaskContexts(taskId);
  const [adding, setAdding] = useState(false);

  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between">
        <h3 className="text-xs font-semibold tracking-wider text-muted uppercase">Context</h3>
        {!adding && (
          <Button size="sm" variant="ghost" onClick={() => setAdding(true)}>
            + 追加
          </Button>
        )}
      </div>
      {contexts.length === 0 && !adding && (
        <p className="text-xs text-muted">エージェントに渡す参照情報(リポジトリ、仕様など)はまだありません</p>
      )}
      <ul className="space-y-1.5">
        {contexts.map((c) => (
          <ContextRow key={c.key} taskId={taskId} context={c} />
        ))}
      </ul>
      {adding && <ContextForm taskId={taskId} onDone={() => setAdding(false)} />}
    </div>
  );
}

function ContextRow({
  taskId,
  context,
}: {
  taskId: string;
  context: { key: string; kind: string; description: string; ownerType: string };
}) {
  const [open, setOpen] = useState(false);
  const isFile = context.kind === "file";
  const { data } = useTaskContextValue(taskId, context.key, open && !isFile);
  if (isFile) {
    return (
      <li className="rounded-lg border border-line bg-surface px-3 py-2 text-sm">
        <div className="flex items-baseline justify-between gap-2">
          <a
            href={taskContextFileUrl(taskId, context.key)}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[13px] text-user hover:underline"
          >
            {context.key}
          </a>
          <a href={taskContextFileUrl(taskId, context.key, true)} className="text-xs text-muted hover:text-ink">
            保存
          </a>
        </div>
        <span className="text-xs text-muted">
          file{context.ownerType === "project" ? " ・ プロジェクト" : ""}
        </span>
        <p className="text-xs text-muted">{context.description}</p>
      </li>
    );
  }
  return (
    <li className="rounded-lg border border-line bg-surface px-3 py-2 text-sm">
      <button type="button" className="w-full text-left" onClick={() => setOpen(!open)}>
        <span className="font-mono text-[13px]">{context.key}</span>
        <span className="ml-2 text-xs text-muted">
          {context.kind}
          {context.ownerType === "project" ? " ・ プロジェクト" : ""}
        </span>
        <p className="text-xs text-muted">{context.description}</p>
      </button>
      {open && data && (
        <p className="mt-2 rounded bg-sunken px-2 py-1.5 font-mono text-xs break-all whitespace-pre-wrap">{data.value}</p>
      )}
    </li>
  );
}

function ContextForm({ taskId, onDone }: { taskId: string; onDone: () => void }) {
  const put = usePutTaskContext();
  const upload = useUploadTaskContextFile();
  const [key, setKey] = useState("");
  const [kind, setKind] = useState<"text" | "url" | "file">("text");
  const [value, setValue] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [description, setDescription] = useState("");
  const pending = put.isPending || upload.isPending;
  const hasValue = kind === "file" ? file !== null : value !== "";

  return (
    <form
      className="space-y-2 rounded-lg border border-line bg-sunken p-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (kind === "file") {
          if (file) upload.mutate({ id: taskId, key, file, description }, { onSuccess: onDone });
        } else {
          put.mutate({ id: taskId, key, kind, value, description }, { onSuccess: onDone });
        }
      }}
    >
      <div className="flex gap-2">
        <input className={inputClass} placeholder="key(例: repo, spec)" value={key} onChange={(e) => setKey(e.target.value)} />
        <select className={`${inputClass} w-28`} value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
          <option value="text">text</option>
          <option value="url">url</option>
          <option value="file">file</option>
        </select>
      </div>
      {kind === "file" ? (
        <input
          type="file"
          className="block w-full text-sm text-muted file:mr-3 file:rounded file:border-0 file:bg-surface file:px-3 file:py-1.5 file:text-ink"
          onChange={(e) => {
            const picked = e.target.files?.[0] ?? null;
            setFile(picked);
            // key が空ならファイル名から決める
            if (picked && !key.trim()) setKey(picked.name.replace(/\.[^.]+$/, ""));
          }}
        />
      ) : (
        <textarea className={inputClass} rows={3} placeholder="内容 / URL" value={value} onChange={(e) => setValue(e.target.value)} />
      )}
      <input
        className={inputClass}
        placeholder="いつ必要か(エージェントが取得を判断する説明)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>
          やめる
        </Button>
        <Button size="sm" variant="primary" type="submit" disabled={!key.trim() || !hasValue || !description.trim() || pending}>
          保存
        </Button>
      </div>
    </form>
  );
}
