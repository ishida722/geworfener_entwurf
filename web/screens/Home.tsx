import { useHumanView, useTodayView, useWarnings, type TaskWithProject } from "../api";
import { TaskList } from "../components/TaskCard";
import { Empty, Loading, Section } from "../components/ui";
import { href } from "../router";

// 人間のビュー(仕様 4.3)と今日のビュー(4.4)
export function Home() {
  const human = useHumanView();
  const today = useTodayView();
  const { data: warnings } = useWarnings();

  if (human.isLoading || today.isLoading) return <Loading />;

  const todayTasks = today.data ?? [];
  const todayIds = new Set(todayTasks.map((t) => t.id));
  const all = human.data ?? [];
  const doing = all.filter((t) => t.status === "doing" && !todayIds.has(t.id));
  const inReview = all.filter((t) => t.status === "in_review");
  const next = all.filter((t) => t.status === "next" && !todayIds.has(t.id));
  const stalled = warnings?.stalledProjects.length ?? 0;

  return (
    <div className="space-y-7">
      {todayTasks.length > 0 && (
        <Section title="今日" count={todayTasks.length}>
          <TaskList tasks={todayTasks} />
        </Section>
      )}

      {doing.length > 0 && (
        <Section title="作業中" count={doing.length}>
          <TaskList tasks={doing} />
        </Section>
      )}

      {inReview.length > 0 && (
        <Section title="エージェントからのレビュー待ち" count={inReview.length}>
          <TaskList tasks={inReview} />
        </Section>
      )}

      <Section title="次の一手" count={next.length}>
        {next.length === 0 ? <Empty>next のタスクはありません。Inbox やプロジェクトから選びましょう</Empty> : <ByProject tasks={next} />}
      </Section>

      {stalled > 0 && (
        <a
          href={href("/projects")}
          className="block rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn"
        >
          次の一手が決まっていないプロジェクトが {stalled} 件あります →
        </a>
      )}
    </div>
  );
}

function ByProject({ tasks }: { tasks: TaskWithProject[] }) {
  const groups = new Map<string, TaskWithProject[]>();
  for (const t of tasks) {
    const key = t.projectName ?? "";
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  return (
    <div className="space-y-4">
      {[...groups].map(([name, items]) => (
        <div key={name} className="space-y-1.5">
          <a href={href(`/projects/${items[0]!.projectId}`)} className="px-1 text-sm font-medium hover:underline">
            {name}
          </a>
          <TaskList tasks={items} showProject={false} />
        </div>
      ))}
    </div>
  );
}
