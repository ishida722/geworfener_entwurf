import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { addComment, createTask } from "../src/domain/tasks";
import { transitionTask } from "../src/domain/transitions";
import { searchTasks } from "../src/domain/views";
import app from "../src/index";
import { makeCtx, makeProject, NOW } from "./helpers";

const later = (minutes: number) => makeCtx(new Date(NOW.getTime() + minutes * 60_000));
const titles = async (input: Parameters<typeof searchTasks>[1]) =>
  (await searchTasks(makeCtx(), input)).map((t) => t.title);

async function setup() {
  const p1 = await makeProject("P1");
  const p2 = await makeProject("P2");
  const inbox = await createTask(later(1), USER, { title: "Inbox のメモ" });
  const next = await createTask(later(2), USER, { title: "設計を見直す", projectId: p1.id, status: "next" });
  const done = await createTask(later(3), USER, { title: "デプロイする", projectId: p2.id, status: "next" });
  await transitionTask(later(4), USER, done.id, "doing");
  await transitionTask(later(5), USER, done.id, "done");
  await addComment(later(6), USER, next.id, "Simple UI の構成も含める");
  return { p1, p2, inbox, next, done };
}

describe("タスクの一覧・検索", () => {
  it("条件なしなら inbox や完了を含むすべてを、更新の新しい順に返す", async () => {
    await setup();
    expect(await titles({})).toEqual(["デプロイする", "設計を見直す", "Inbox のメモ"]);
  });

  it("状態とプロジェクトで絞り込める。projectId: null はプロジェクト未定のみ", async () => {
    const { p1 } = await setup();
    expect(await titles({ statuses: ["inbox", "done"] })).toEqual(["デプロイする", "Inbox のメモ"]);
    expect(await titles({ projectId: p1.id })).toEqual(["設計を見直す"]);
    expect(await titles({ projectId: null })).toEqual(["Inbox のメモ"]);
  });

  it("タイトルとコメント本文をキーワードで探す。大文字小文字は区別せず、% や _ は文字として扱う", async () => {
    await setup();
    expect(await titles({ query: "デプロイ" })).toEqual(["デプロイする"]);
    expect(await titles({ query: "simple ui" })).toEqual(["設計を見直す"]);
    expect(await titles({ query: "%" })).toEqual([]);
  });

  it("件数を制限できる", async () => {
    await setup();
    expect(await titles({ limit: 1 })).toEqual(["デプロイする"]);
  });

  it("REST の GET /api/tasks でも探せる", async () => {
    await setup();
    const res = await app.request("/api/tasks?status=inbox,next&q=%E8%A8%AD%E8%A8%88", {}, { ...env, DEV_USER_AUTH: "true" });
    expect(((await res.json()) as { title: string }[]).map((t) => t.title)).toEqual(["設計を見直す"]);
    const none = await app.request("/api/tasks?projectId=none", {}, { ...env, DEV_USER_AUTH: "true" });
    expect(((await none.json()) as { title: string }[]).map((t) => t.title)).toEqual(["Inbox のメモ"]);
    const bad = await app.request("/api/tasks?status=unknown", {}, { ...env, DEV_USER_AUTH: "true" });
    expect(bad.status).toBe(400);
  });
});
