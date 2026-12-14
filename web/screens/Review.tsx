import { useState } from "react";
import { useAgents, useInReview, useTaskDetail, useTransition, type TaskWithProject } from "../api";
import { LinkifiedText, PullRequestLinks } from "../components/Links";
import { useOpenTask } from "../components/TaskDrawer";
import { Button, Empty, inputClass, Loading, Section } from "../components/ui";
import { timeAgo } from "../labels";

// エージェントの作業結果を確認し、承認か差し戻しを決める
export function Review() {
  const { data = [], isLoading } = useInReview();
  if (isLoading) return <Loading />;
  return (
    <Section title="レビュー待ち" count={data.length}>
      {data.length === 0 ? (
        <Empty>レビュー待ちのタスクはありません</Empty>
      ) : (
        <div className="space-y-3">
          {data.map((t) => (
            <ReviewItem key={t.id} task={t} />
          ))}
        </div>
      )}
    </Section>
  );
}

function ReviewItem({ task }: { task: TaskWithProject }) {
  const { data: detail } = useTaskDetail(task.id);
  const { data: agents = [] } = useAgents();
  const transition = useTransition();
  const openTask = useOpenTask();
  const [rejecting, setRejecting] = useState(false);
  const [comment, setComment] = useState("");

  // 直近のやりとりだけを見せる。全体は詳細パネルで見る
  const comments = detail?.comments.slice(-3) ?? [];
  const agentName = agents.find((a) => a.id === task.assigneeId)?.name ?? "エージェント";

  return (
    <div className="space-y-3 rounded-lg border border-line border-l-[3px] border-l-user bg-surface p-4">
      <div>
        <button type="button" className="text-left text-[15px] font-medium hover:underline" onClick={() => openTask(task.id)}>
          {task.title}
        </button>
        <div className="text-xs text-muted">
          {task.projectName} ・ {agentName}
        </div>
      </div>
      {/* PR はコメントのどこに書かれていても拾う(直近 3 件に限らない) */}
      <PullRequestLinks bodies={detail?.comments.map((c) => c.body) ?? []} />
      {comments.length > 0 && (
        <ul className="space-y-1.5">
          {comments.map((c) => (
            <li key={c.id} className={`rounded-md px-3 py-2 text-sm ${c.authorType === "agent" ? "bg-agent-soft" : "bg-sunken"}`}>
              <div className="text-xs text-muted">
                {c.authorType === "agent" ? agentName : "あなた"} ・ {timeAgo(c.createdAt)}
              </div>
              <LinkifiedText text={c.body} />
            </li>
          ))}
        </ul>
      )}
      {rejecting ? (
        <div className="space-y-2">
          <textarea
            className={inputClass}
            rows={3}
            placeholder="直してほしいこと(必須)"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
              やめる
            </Button>
            <Button
              size="sm"
              variant="agent"
              disabled={!comment.trim() || transition.isPending}
              onClick={() => transition.mutate({ id: task.id, to: "standby", comment })}
            >
              差し戻す
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button variant="primary" disabled={transition.isPending} onClick={() => transition.mutate({ id: task.id, to: "done" })}>
            承認する
          </Button>
          <Button onClick={() => setRejecting(true)}>差し戻す</Button>
        </div>
      )}
    </div>
  );
}
