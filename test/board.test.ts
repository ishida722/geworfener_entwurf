import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { boardView, moveTask } from "../src/domain/board";
import { createTask } from "../src/domain/tasks";
import { transitionTask } from "../src/domain/transitions";
import { updateProject } from "../src/domain/projects";
import { makeAgent, makeCtx, makeProject, NOW } from "./helpers";

async function nextTasks(projectId: string, titles: string[]) {
  const out = [];
  for (const title of titles) {
    out.push(await createTask(makeCtx(), USER, { title, projectId, status: "next" }));
  }
  return out;
}

const column = async (status: string) =>
  (await boardView(makeCtx())).filter((t) => t.status === status).map((t) => t.title);

describe("ボード", () => {
  it("作成した順に列の下へ積む。プロジェクト名を付けて返す", async () => {
    const p = await makeProject("ブログ");
    await nextTasks(p.id, ["A", "B", "C"]);
    expect(await column("next")).toEqual(["A", "B", "C"]);
    expect((await boardView(makeCtx()))[0]).toMatchObject({ projectName: "ブログ" });
  });

  it("同じ列で並び替える", async () => {
    const p = await makeProject();
    const [a, b, c] = await nextTasks(p.id, ["A", "B", "C"]);
    await moveTask(makeCtx(), USER, c!.id, { nextId: a!.id }); // 先頭へ
    expect(await column("next")).toEqual(["C", "A", "B"]);
    await moveTask(makeCtx(), USER, c!.id, { prevId: a!.id, nextId: b!.id }); // 間へ
    expect(await column("next")).toEqual(["A", "C", "B"]);
    await moveTask(makeCtx(), USER, a!.id, { prevId: b!.id }); // 末尾へ
    expect(await column("next")).toEqual(["C", "B", "A"]);
  });

  it("別の列へ移すと状態遷移する", async () => {
    const p = await makeProject();
    const [a, b] = await nextTasks(p.id, ["A", "B"]);
    await transitionTask(makeCtx(), USER, b!.id, "doing");
    const moved = await moveTask(makeCtx(), USER, a!.id, { to: "doing", nextId: b!.id });
    expect(moved.status).toBe("doing");
    expect(await column("doing")).toEqual(["A", "B"]);
  });

  it("状態遷移を経ずに列を移した場合も、移動先の一番下に置く", async () => {
    const p = await makeProject();
    const [a, b] = await nextTasks(p.id, ["A", "B"]);
    await transitionTask(makeCtx(), USER, a!.id, "later");
    await transitionTask(makeCtx(), USER, b!.id, "later");
    await transitionTask(makeCtx(), USER, a!.id, "next");
    await transitionTask(makeCtx(), USER, a!.id, "later");
    expect(await column("later")).toEqual(["B", "A"]);
  });

  it("許可されない遷移や不正な基準は拒否し、状態を変えない", async () => {
    const p = await makeProject();
    const [a, b] = await nextTasks(p.id, ["A", "B"]);
    // next → in_review は人間にはできない
    await expect(moveTask(makeCtx(), USER, a!.id, { to: "in_review" })).rejects.toMatchObject({
      code: "invalid_transition",
    });
    // 基準のタスクが移動先の列にない
    await expect(moveTask(makeCtx(), USER, a!.id, { to: "later", nextId: b!.id })).rejects.toMatchObject({
      code: "validation",
    });
    expect(await column("next")).toEqual(["A", "B"]);
  });

  it("間隔が詰まったら振り直して並び替えを続けられる", async () => {
    const p = await makeProject();
    const [a, b, c] = await nextTasks(p.id, ["A", "B", "C"]);
    // A と B の間に C を何度も入れ替えて間隔を詰める
    for (let i = 0; i < 60; i++) {
      await moveTask(makeCtx(), USER, c!.id, { prevId: a!.id, nextId: b!.id });
      await moveTask(makeCtx(), USER, b!.id, { prevId: a!.id, nextId: c!.id });
    }
    expect(await column("next")).toEqual(["A", "B", "C"]);
  });

  it("someday のプロジェクトと、7日より前の完了は出さない", async () => {
    const p = await makeProject("P1");
    const s = await makeProject("P2");
    const [a, old] = await nextTasks(p.id, ["今週完了", "先月完了"]);
    await nextTasks(s.id, ["いつか"]);
    await updateProject(makeCtx(), s.id, { status: "someday" });
    for (const [t, at] of [
      [a!, NOW],
      [old!, new Date(NOW.getTime() - 8 * 24 * 60 * 60 * 1000)],
    ] as const) {
      await transitionTask(makeCtx(at), USER, t.id, "doing");
      await transitionTask(makeCtx(at), USER, t.id, "done");
    }
    expect((await boardView(makeCtx())).map((t) => t.title)).toEqual(["今週完了"]);
  });

  it("inbox(プロジェクト未定を含む)も並べ、プロジェクトを決めて別の列へ移せる", async () => {
    const p = await makeProject();
    const loose = await createTask(makeCtx(), USER, { title: "未整理" });
    expect(await column("inbox")).toEqual(["未整理"]);

    // プロジェクト未定のままでは inbox から出せない
    await expect(moveTask(makeCtx(), USER, loose.id, { to: "next" })).rejects.toMatchObject({ code: "validation" });
    const moved = await moveTask(makeCtx(), USER, loose.id, { to: "next", projectId: p.id });
    expect(moved).toMatchObject({ status: "next", projectId: p.id });
    expect(await column("next")).toEqual(["未整理"]);
  });

  it("エージェントは移動 API を使えない", async () => {
    const p = await makeProject();
    const [a] = await nextTasks(p.id, ["A"]);
    const agent = await makeAgent();
    const { default: app } = await import("../src/index");
    const res = await app.request(
      `/api/tasks/${a!.id}/move`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${agent.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ to: "later" }),
      },
      { ...env, DEV_USER_AUTH: "true" },
    );
    expect(res.status).toBe(403);
  });
});
