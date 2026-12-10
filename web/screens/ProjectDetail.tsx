import { useEffect, useState } from "react";
import type { ProjectStatus } from "../../src/db/schema";
import { useCreateTask, useProjects, useProjectTasks, useUpdateProject, useWarnings, type TaskStatus } from "../api";
import { ContextPanel } from "../components/ContextPanel";
import { TaskList } from "../components/TaskCard";
import { Button, Empty, inputClass, Loading, Section } from "../components/ui";
import { PROJECT_STATUS_LABEL, STATUS_LABEL } from "../labels";
import { href } from "../router";

// schema.ts を実行時に読み込むと drizzle までバンドルされるので、ラベル側から並びを取る
const PROJECT_STATUSES = Object.keys(PROJECT_STATUS_LABEL) as ProjectStatus[];
const GROUPS: TaskStatus[] = ["doing", "in_review", "standby", "next", "later", "inbox"];

export function ProjectDetail({ id }: { id: string }) {
  const { data: projects, isLoading } = useProjects();
  const { data: tasks = [] } = useProjectTasks(id);
  const { data: warnings } = useWarnings();
  const update = useUpdateProject();
  const project = projects?.find((p) => p.id === id);
  const [condition, setCondition] = useState("");

  useEffect(() => {
    if (project) setCondition(project.completionCondition ?? "");
  }, [project?.completionCondition]);

  if (isLoading) return <Loading />;
  if (!project) return <Empty>プロジェクトが見つかりません</Empty>;

  const stalled = warnings?.stalledProjects.some((p) => p.id === id);

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <a href={href("/projects")} className="text-sm text-muted hover:text-ink">
          ← プロジェクト
        </a>
        <h1 className="text-2xl font-semibold">{project.name}</h1>
        {!project.isDefault && (
          <>
            <label className="block space-y-1">
              <span className="text-xs text-muted">完了条件</span>
              <textarea
                className={inputClass}
                rows={2}
                value={condition}
                onChange={(e) => setCondition(e.target.value)}
                onBlur={() =>
                  condition.trim() &&
                  condition !== project.completionCondition &&
                  update.mutate({ id, completionCondition: condition.trim() })
                }
              />
            </label>
            <div className="inline-flex rounded-md border border-line bg-surface p-0.5">
              {PROJECT_STATUSES.map((s) => (
                <button
                  type="button"
                  key={s}
                  className={`rounded px-3 py-1 text-sm ${project.status === s ? "bg-user text-surface" : "text-muted hover:text-ink"}`}
                  onClick={() => s !== project.status && update.mutate({ id, status: s })}
                >
                  {PROJECT_STATUS_LABEL[s]}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {stalled && (
        <p className="rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn">
          次の一手(next)がありません。思いつかないなら、完了条件が曖昧か、意味を失っているのかもしれません。
          しばらく動かさないなら一時停止にできます。
        </p>
      )}

      {project.status === "paused" && (
        <p className="rounded-lg bg-sunken px-4 py-3 text-sm text-muted">
          一時停止中です。次の一手(次・エージェント待ち・作業中)のタスクができると、進行中に戻ります。
        </p>
      )}

      <ContextPanel owner="projects" ownerId={id} />

      <AddTask projectId={id} />

      {tasks.length === 0 ? (
        <Empty>未完了のタスクはありません</Empty>
      ) : (
        GROUPS.map((status) => {
          const items = tasks.filter((t) => t.status === status);
          return items.length > 0 ? (
            <Section key={status} title={STATUS_LABEL[status]} count={items.length}>
              <TaskList tasks={items} showProject={false} />
            </Section>
          ) : null;
        })
      )}
    </div>
  );
}

function AddTask({ projectId }: { projectId: string }) {
  const create = useCreateTask();
  const [title, setTitle] = useState("");
  const [status, setStatus] = useState<"next" | "later">("next");

  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate({ title: title.trim(), projectId, status }, { onSuccess: () => setTitle("") });
      }}
    >
      <input className={inputClass} placeholder="このプロジェクトにタスクを追加" value={title} onChange={(e) => setTitle(e.target.value)} />
      <select className={`${inputClass} w-24`} value={status} onChange={(e) => setStatus(e.target.value as typeof status)}>
        <option value="next">次</option>
        <option value="later">後で</option>
      </select>
      <Button type="submit" disabled={!title.trim() || create.isPending}>
        追加
      </Button>
    </form>
  );
}
