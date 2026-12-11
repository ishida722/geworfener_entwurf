import { useState } from "react";
import { useInbox, useTransition, type TaskWithProject } from "../api";
import { ProjectPicker } from "../components/ProjectPicker";
import { useOpenTask } from "../components/TaskDrawer";
import { Button, Empty, Loading, Section } from "../components/ui";

// 週次レビュー1: インボックスゼロ。捨てる / プロジェクトに入れる を一件ずつ決める
export function Inbox() {
  const { data = [], isLoading } = useInbox();
  if (isLoading) return <Loading />;
  return (
    <Section title="Inbox" count={data.length}>
      {data.length === 0 ? (
        <Empty>Inbox は空です</Empty>
      ) : (
        <div className="space-y-2">
          {data.map((t) => (
            // 紐付けが外から変わったときは選択をやり直す
            <InboxItem key={`${t.id}:${t.projectId ?? ""}`} task={t} />
          ))}
        </div>
      )}
    </Section>
  );
}

function InboxItem({ task }: { task: TaskWithProject }) {
  // inbox のままプロジェクトだけ紐付けたタスク(MCP の update_task など)は、その選択を初期値にする
  const [projectId, setProjectId] = useState<string | null>(task.projectId);
  const transition = useTransition();
  const openTask = useOpenTask();
  const move = (to: "next" | "later" | "done" | "standby") => projectId && transition.mutate({ id: task.id, to, projectId });

  return (
    <div className="space-y-2.5 rounded-lg border border-line bg-surface p-3">
      <button type="button" className="text-left text-[15px]" onClick={() => openTask(task.id)}>
        {task.title}
      </button>
      <ProjectPicker value={projectId} onChange={setProjectId} />
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" disabled={!projectId || transition.isPending} onClick={() => move("next")}>
          次にやる
        </Button>
        <Button size="sm" disabled={!projectId || transition.isPending} onClick={() => move("later")}>
          後で
        </Button>
        <Button size="sm" variant="agent" disabled={!projectId || transition.isPending} onClick={() => move("standby")}>
          エージェントに渡す
        </Button>
        <Button size="sm" variant="ghost" disabled={!projectId || transition.isPending} onClick={() => move("done")}>
          完了
        </Button>
        <Button
          size="sm"
          variant="danger"
          className="ml-auto"
          disabled={transition.isPending}
          onClick={() => transition.mutate({ id: task.id, to: "dropped" })}
        >
          捨てる
        </Button>
      </div>
    </div>
  );
}
