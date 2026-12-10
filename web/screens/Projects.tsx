import { useState } from "react";
import { useCreateProject, useProjects, useWarnings, type Project } from "../api";
import { useOpenTask } from "../components/TaskDrawer";
import { Badge, Button, Empty, inputClass, Loading, Section } from "../components/ui";
import { PROJECT_STATUS_LABEL, shortDate } from "../labels";
import { href } from "../router";

export function Projects() {
  const { data: projects = [], isLoading } = useProjects();
  const { data: warnings } = useWarnings();
  const [showClosed, setShowClosed] = useState(false);

  if (isLoading) return <Loading />;

  const stalledIds = new Set(warnings?.stalledProjects.map((p) => p.id));
  const byStatus = (s: Project["status"]) => projects.filter((p) => p.status === s);
  const closed = [...byStatus("done"), ...byStatus("dropped")];

  return (
    <div className="space-y-7">
      {warnings && <Warnings warnings={warnings} />}

      <Section title="進行中" count={byStatus("active").length}>
        <ProjectList projects={byStatus("active")} stalledIds={stalledIds} />
      </Section>

      <NewProject />

      {byStatus("paused").length > 0 && (
        <Section title="一時停止中" count={byStatus("paused").length}>
          <ProjectList projects={byStatus("paused")} />
        </Section>
      )}

      {byStatus("someday").length > 0 && (
        <Section title="いつか" count={byStatus("someday").length}>
          <ProjectList projects={byStatus("someday")} />
        </Section>
      )}

      {closed.length > 0 && (
        <Section
          title="終わったもの"
          count={closed.length}
          action={
            <Button size="sm" variant="ghost" onClick={() => setShowClosed(!showClosed)}>
              {showClosed ? "隠す" : "表示"}
            </Button>
          }
        >
          {showClosed && <ProjectList projects={closed} />}
        </Section>
      )}
    </div>
  );
}

function ProjectList({ projects, stalledIds }: { projects: Project[]; stalledIds?: Set<string> }) {
  if (projects.length === 0) return <Empty>ありません</Empty>;
  return (
    <div className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-surface">
      {projects.map((p) => (
        <a key={p.id} href={href(`/projects/${p.id}`)} className="block px-4 py-3 hover:bg-sunken">
          <div className="flex items-center gap-2">
            <span className="font-medium">{p.name}</span>
            {stalledIds?.has(p.id) && <Badge tone="warn">next なし</Badge>}
            {p.status !== "active" && <Badge>{PROJECT_STATUS_LABEL[p.status]}</Badge>}
          </div>
          {p.completionCondition && <p className="mt-0.5 text-sm text-muted">完了条件: {p.completionCondition}</p>}
        </a>
      ))}
    </div>
  );
}

type Warnings = NonNullable<ReturnType<typeof useWarnings>["data"]>;

function Warnings({ warnings }: { warnings: Warnings }) {
  const openTask = useOpenTask();
  const items = [
    ...warnings.scheduledAfterDue.map((t) => ({
      id: t.id,
      text: `「${t.title}」の実行予定日(${shortDate(t.scheduledOn!)})が締切(${shortDate(t.dueOn!)})より後です`,
    })),
    ...warnings.overdueSchedule.map((t) => ({
      id: t.id,
      text: `「${t.title}」の実行予定日(${shortDate(t.scheduledOn!)})を過ぎています。再設定するか外しましょう`,
    })),
  ];
  const closedWithOpen = warnings.closedProjectsWithOpenTasks;
  if (items.length === 0 && closedWithOpen.length === 0) return null;

  return (
    <Section title="確認が必要なもの" count={items.length + closedWithOpen.length}>
      <ul className="space-y-1.5 text-sm">
        {items.map((w) => (
          <li key={w.id}>
            <button type="button" className="w-full rounded-lg bg-warn-soft px-3 py-2 text-left text-warn" onClick={() => openTask(w.id)}>
              {w.text}
            </button>
          </li>
        ))}
        {closedWithOpen.map((p) => (
          <li key={p.id}>
            <a href={href(`/projects/${p.id}`)} className="block rounded-lg bg-warn-soft px-3 py-2 text-warn">
              「{p.name}」は{PROJECT_STATUS_LABEL[p.status]}ですが、未完了のタスクが残っています
            </a>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function NewProject() {
  const create = useCreateProject();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [condition, setCondition] = useState("");

  if (!open) {
    return (
      <Button variant="ghost" onClick={() => setOpen(true)}>
        + 新しいプロジェクト
      </Button>
    );
  }
  return (
    <form
      className="space-y-2 rounded-lg border border-line bg-surface p-4"
      onSubmit={(e) => {
        e.preventDefault();
        create.mutate(
          { name, completionCondition: condition },
          {
            onSuccess: (p) => {
              setOpen(false);
              setName("");
              setCondition("");
              location.hash = `/projects/${p.id}`;
            },
          },
        );
      }}
    >
      <input className={inputClass} placeholder="プロジェクト名" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      <textarea
        className={inputClass}
        rows={2}
        placeholder="完了条件(何が満たされたら終わりか)"
        value={condition}
        onChange={(e) => setCondition(e.target.value)}
      />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" onClick={() => setOpen(false)}>
          やめる
        </Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || !condition.trim() || create.isPending}>
          作成
        </Button>
      </div>
    </form>
  );
}
