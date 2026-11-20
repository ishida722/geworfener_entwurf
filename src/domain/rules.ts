// 状態遷移のルール。DB に依存しないので、フロントエンドからも使う
import type { ActorType, TaskStatus } from "../db/schema";

export type Rule = { from: TaskStatus; to: TaskStatus; actors: readonly ActorType[] };

const USER_ONLY = ["user"] as const;
const AGENT_ONLY = ["agent"] as const;
// 整理(inbox → 後で / 次、後で ⇄ 次)は人間もエージェントもできる。完了・手放す・渡す・着手は人間だけ
const TRIAGE = ["user", "agent"] as const;

// 許可された遷移の一覧。ここにないものはすべて拒否する
export const TRANSITIONS: readonly Rule[] = [
  // 共通(整理)。エージェントも MCP の update_task で整理できる
  { from: "inbox", to: "later", actors: TRIAGE },
  { from: "inbox", to: "next", actors: TRIAGE },
  { from: "later", to: "next", actors: TRIAGE },
  { from: "next", to: "later", actors: TRIAGE },
  // エージェント
  { from: "next", to: "standby", actors: USER_ONLY }, // エージェントに渡す
  { from: "inbox", to: "standby", actors: USER_ONLY }, // inbox から直接エージェントに渡す
  { from: "standby", to: "next", actors: USER_ONLY }, // 取り下げ
  { from: "standby", to: "doing", actors: AGENT_ONLY }, // 取得(claimTask 経由)
  { from: "doing", to: "in_review", actors: AGENT_ONLY },
  { from: "doing", to: "standby", actors: ["user", "agent"] }, // 失敗時の差し戻し
  { from: "in_review", to: "done", actors: USER_ONLY },
  { from: "in_review", to: "standby", actors: USER_ONLY }, // レビューNG
  // 人間
  { from: "next", to: "doing", actors: USER_ONLY },
  { from: "later", to: "doing", actors: USER_ONLY }, // 後回しにしていたものにそのまま着手する
  { from: "doing", to: "next", actors: USER_ONLY }, // 中断
  { from: "doing", to: "done", actors: USER_ONLY },
  { from: "done", to: "next", actors: USER_ONLY }, // 再オープン
  // 直接完了: 人間はどの状態からでも完了にできる(doing → done と in_review → done は上で定義済み)
  ...(["inbox", "later", "next", "standby"] as const).map((from) => ({
    from,
    to: "done" as const,
    actors: USER_ONLY,
  })),
  // 手放す・復活
  ...(["inbox", "later", "next", "standby", "doing", "in_review"] as const).map((from) => ({
    from,
    to: "dropped" as const,
    actors: USER_ONLY,
  })),
  { from: "dropped", to: "inbox", actors: USER_ONLY },
];

export function findRule(from: TaskStatus, to: TaskStatus): Rule | undefined {
  return TRANSITIONS.find((r) => r.from === from && r.to === to);
}

// actor が from から遷移できる先の一覧
export function nextStatuses(from: TaskStatus, actor: ActorType): TaskStatus[] {
  return TRANSITIONS.filter((r) => r.from === from && r.actors.includes(actor)).map((r) => r.to);
}
