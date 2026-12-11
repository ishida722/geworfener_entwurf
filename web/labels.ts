import type { ProjectStatus } from "../src/db/schema";
import type { TaskStatus } from "./api";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  inbox: "Inbox",
  later: "後で",
  next: "次",
  standby: "エージェント待ち",
  doing: "作業中",
  in_review: "レビュー待ち",
  done: "完了",
  dropped: "手放した",
};

export const PROJECT_STATUS_LABEL: Record<ProjectStatus, string> = {
  active: "進行中",
  paused: "一時停止",
  someday: "いつか",
  done: "完了",
  dropped: "手放した",
};

const TRANSITION_LABEL: Partial<Record<`${TaskStatus}>${TaskStatus}`, string>> = {
  "inbox>next": "次にやる",
  "inbox>later": "後で",
  "later>next": "次にやる",
  "next>later": "後でにする",
  "next>doing": "着手する",
  "later>doing": "着手する",
  "next>standby": "エージェントに渡す",
  "inbox>standby": "エージェントに渡す",
  "standby>next": "取り下げる",
  "doing>next": "中断する",
  "doing>done": "完了",
  "inbox>done": "完了にする",
  "later>done": "完了にする",
  "next>done": "完了にする",
  "standby>done": "完了にする",
  "doing>standby": "エージェントに戻す",
  "in_review>done": "承認する",
  "in_review>standby": "差し戻す",
  "done>next": "再開する",
  "dropped>inbox": "Inbox に戻す",
};

export const transitionLabel = (from: TaskStatus, to: TaskStatus) =>
  TRANSITION_LABEL[`${from}>${to}`] ?? (to === "dropped" ? "手放す" : `${STATUS_LABEL[to]}へ`);

// ブラウザのタイムゾーンでの今日 (YYYY-MM-DD)
export const todayString = () => new Date().toLocaleDateString("en-CA");

export const shortDate = (d: string) => {
  const [, m, day] = d.split("-");
  return `${Number(m)}/${Number(day)}`;
};

export const timeAgo = (iso: string) => {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "たった今";
  if (diff < 3600) return `${Math.floor(diff / 60)}分前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}時間前`;
  return new Date(iso).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric" });
};
