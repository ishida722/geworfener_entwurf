import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { createTask, getTaskDetail } from "../src/domain/tasks";
import { claimNextTask, claimTask, transitionTask } from "../src/domain/transitions";
import { makeAgent, makeCtx, makeProject } from "./helpers";

async function nextTask(projectId: string, extra: { scheduledOn?: string } = {}) {
  return createTask(makeCtx(), USER, { title: "t", projectId, status: "next", ...extra });
}

async function standbyTask(projectId: string, agentId?: string | null, scheduledOn?: string) {
  const t = await nextTask(projectId, { scheduledOn });
  return transitionTask(makeCtx(), USER, t.id, "standby", { agentId });
}

describe("基本の遷移", () => {
  it("inbox → next でプロジェクトを指定し、TaskEvent が記録される", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "思いつき" });
    expect(t.status).toBe("inbox");

    const moved = await transitionTask(makeCtx(), USER, t.id, "next", { projectId: p.id });
    expect(moved).toMatchObject({ status: "next", projectId: p.id });

    const detail = await getTaskDetail(makeCtx(), t.id);
    expect(detail.events.map((e) => [e.fromStatus, e.toStatus])).toEqual([
      [null, "inbox"],
      ["inbox", "next"],
    ]);
  });

  it("プロジェクト未指定で inbox から出せない", async () => {
    const t = await createTask(makeCtx(), USER, { title: "x" });
    await expect(transitionTask(makeCtx(), USER, t.id, "later")).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("inbox のまま捨てられ、復活もできる", async () => {
    const t = await createTask(makeCtx(), USER, { title: "x" });
    const dropped = await transitionTask(makeCtx(), USER, t.id, "dropped");
    expect(dropped.status).toBe("dropped");
    const revived = await transitionTask(makeCtx(), USER, t.id, "inbox");
    expect(revived.status).toBe("inbox");
  });

  it("許可されていない遷移は拒否する", async () => {
    const p = await makeProject();
    const t = await nextTask(p.id);
    await expect(transitionTask(makeCtx(), USER, t.id, "in_review")).rejects.toMatchObject({
      code: "invalid_transition",
    });
  });

  it("人間の作業: next → doing → done で completed_at が入り、再オープンで消える", async () => {
    const p = await makeProject();
    const t = await nextTask(p.id);
    await transitionTask(makeCtx(), USER, t.id, "doing");
    const done = await transitionTask(makeCtx(), USER, t.id, "done");
    expect(done.completedAt).not.toBeNull();
    const reopened = await transitionTask(makeCtx(), USER, t.id, "next");
    expect(reopened.completedAt).toBeNull();
  });

});

describe("エージェントとの協働", () => {
  it("standby → 取得 → in_review → done の一連の流れ", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await standbyTask(p.id, agent.id);
    expect(t).toMatchObject({ status: "standby", assigneeType: "agent", assigneeId: agent.id });

    const claimed = await claimTask(makeCtx(), agent, t.id);
    expect(claimed.status).toBe("doing");

    const submitted = await transitionTask(makeCtx(), agent, t.id, "in_review", {
      comment: "対応しました",
    });
    expect(submitted.status).toBe("in_review");

    await expect(transitionTask(makeCtx(), agent, t.id, "done")).rejects.toMatchObject({
      code: "forbidden",
    });
    const done = await transitionTask(makeCtx(), USER, t.id, "done");
    expect(done.status).toBe("done");

    const detail = await getTaskDetail(makeCtx(), t.id);
    expect(detail.comments.map((c) => [c.authorType, c.body])).toEqual([["agent", "対応しました"]]);
    expect(detail.events.at(-1)).toMatchObject({ actorType: "user", toStatus: "done" });
  });

  it("差し戻しにはコメントが必要で、同じエージェントが再取得できる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await standbyTask(p.id, agent.id);
    await claimTask(makeCtx(), agent, t.id);
    await transitionTask(makeCtx(), agent, t.id, "in_review");

    await expect(transitionTask(makeCtx(), USER, t.id, "standby")).rejects.toMatchObject({
      code: "validation",
    });
    const back = await transitionTask(makeCtx(), USER, t.id, "standby", { comment: "ここを直して" });
    expect(back).toMatchObject({ status: "standby", assigneeId: agent.id });
    expect((await claimTask(makeCtx(), agent, t.id)).status).toBe("doing");
  });

  it("人間はどの状態からでも直接 done にできる", async () => {
    const p = await makeProject();
    const later = await createTask(makeCtx(), USER, { title: "later", projectId: p.id, status: "later" });
    const next = await createTask(makeCtx(), USER, { title: "next", projectId: p.id, status: "next" });
    const inbox = await createTask(makeCtx(), USER, { title: "inbox" });
    for (const t of [later, next]) {
      const done = await transitionTask(makeCtx(), USER, t.id, "done");
      expect(done).toMatchObject({ status: "done" });
      expect(done.completedAt).not.toBeNull();
    }
    // inbox からはプロジェクトを決めて完了にする
    await expect(transitionTask(makeCtx(), USER, inbox.id, "done")).rejects.toMatchObject({ code: "validation" });
    expect(await transitionTask(makeCtx(), USER, inbox.id, "done", { projectId: p.id })).toMatchObject({
      status: "done",
      projectId: p.id,
    });
  });

  it("エージェントが作業中・取得待ちのタスクも人間は done にできる。エージェントはできない", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const waiting = await standbyTask(p.id, agent.id);
    expect(await transitionTask(makeCtx(), USER, waiting.id, "done")).toMatchObject({ status: "done" });

    const working = await standbyTask(p.id, agent.id);
    await claimTask(makeCtx(), agent, working.id);
    await expect(transitionTask(makeCtx(), agent, working.id, "done")).rejects.toMatchObject({ code: "forbidden" });
    expect(await transitionTask(makeCtx(), USER, working.id, "done")).toMatchObject({ status: "done" });
  });

  it("後で から直接 作業中 にできる(人間のみ)", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "後回し", projectId: p.id, status: "later" });
    const agent = await makeAgent();
    await expect(transitionTask(makeCtx(), agent, t.id, "doing")).rejects.toMatchObject({ code: "forbidden" });
    expect(await transitionTask(makeCtx(), USER, t.id, "doing")).toMatchObject({
      status: "doing",
      assigneeType: "user",
      assigneeId: "me",
    });
  });

  it("inbox から直接エージェントに渡せる(プロジェクトは必須)", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "調べもの" });
    await expect(transitionTask(makeCtx(), USER, t.id, "standby")).rejects.toMatchObject({ code: "validation" });
    const handed = await transitionTask(makeCtx(), USER, t.id, "standby", { projectId: p.id });
    expect(handed).toMatchObject({ status: "standby", projectId: p.id, assigneeType: "agent", assigneeId: null });
    expect((await claimTask(makeCtx(), agent, t.id)).status).toBe("doing");
  });

  it("同じタスクを二重に取得できない", async () => {
    const p = await makeProject();
    const a1 = await makeAgent("a1");
    const a2 = await makeAgent("a2");
    const t = await standbyTask(p.id, null);

    const results = await Promise.allSettled([
      claimTask(makeCtx(), a1, t.id),
      claimTask(makeCtx(), a2, t.id),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected")).toHaveLength(1);
    const detail = await getTaskDetail(makeCtx(), t.id);
    expect(detail.events.filter((e) => e.toStatus === "doing")).toHaveLength(1);
  });

  it("他のエージェント宛てのタスクは取得できない", async () => {
    const p = await makeProject();
    const a1 = await makeAgent("a1");
    const a2 = await makeAgent("a2");
    const t = await standbyTask(p.id, a1.id);
    await expect(claimTask(makeCtx(), a2, t.id)).rejects.toMatchObject({
      code: "forbidden",
      message: expect.stringContaining("他のエージェントに割り当てられています"),
    });
  });

  it("taskId を指定すれば、担当未指定のタスクを実行予定日前でも取得してレビューに出せる", async () => {
    // 2026-12-08 の事象: 実行予定日が翌日のカードを claim して conflict になり、submit_for_review も通らなかった
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await standbyTask(p.id, null, "2026-10-21");
    expect(await claimNextTask(makeCtx(), agent)).toBeUndefined();
    expect(await claimTask(makeCtx(), agent, t.id)).toMatchObject({ status: "doing", assigneeId: agent.id });
    expect(await transitionTask(makeCtx(), agent, t.id, "in_review", { comment: "済" })).toMatchObject({
      status: "in_review",
    });
  });

  it("取得できない理由をエラーで示す", async () => {
    const p = await makeProject();
    const someday = await makeProject("S", "someday");
    const a1 = await makeAgent("a1");
    const a2 = await makeAgent("a2");

    const inSomeday = await standbyTask(someday.id, null);
    await expect(claimTask(makeCtx(), a1, inSomeday.id)).rejects.toMatchObject({
      code: "conflict",
      message: expect.stringContaining("プロジェクトが進行中(active)ではない"),
    });

    const taken = await standbyTask(p.id, null);
    await claimTask(makeCtx(), a1, taken.id);
    await expect(claimTask(makeCtx(), a2, taken.id)).rejects.toMatchObject({
      message: expect.stringContaining("他のエージェントが取得済み"),
    });
    await expect(claimTask(makeCtx(), a1, taken.id)).rejects.toMatchObject({
      message: expect.stringContaining("すでに自分が取得しています"),
    });

    const notHanded = await createTask(makeCtx(), USER, { title: "x", projectId: p.id, status: "next" });
    await expect(claimTask(makeCtx(), a1, notHanded.id)).rejects.toMatchObject({
      message: expect.stringContaining("現在の状態: next"),
    });
  });

  it("claim せずにレビューに出そうとすると、先に取得するよう案内する", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await standbyTask(p.id, null);
    await expect(transitionTask(makeCtx(), agent, t.id, "in_review")).rejects.toMatchObject({
      code: "invalid_transition",
      message: expect.stringContaining("先に claim_task で取得してください"),
    });
  });

  it("someday のプロジェクト・実行予定日前のタスクは取得できない", async () => {
    const active = await makeProject("A");
    const someday = await makeProject("S", "someday");
    const agent = await makeAgent();
    // standby に入れたあとで someday に移した想定。ここでは直接 someday プロジェクトに作る
    await standbyTask(someday.id, agent.id);
    await standbyTask(active.id, agent.id, "2026-10-21");
    expect(await claimNextTask(makeCtx(), agent)).toBeUndefined();

    // 実行予定日になれば取得できる
    const tomorrow = makeCtx(new Date("2026-10-21T00:00:00+09:00"));
    expect((await claimNextTask(tomorrow, agent))?.scheduledOn).toBe("2026-10-21");
  });

  it("エージェントは inbox 以外を直接作れないが、整理(inbox → 次、次 ⇄ 後で)はできる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    await expect(
      createTask(makeCtx(), agent, { title: "x", projectId: p.id, status: "next" }),
    ).rejects.toMatchObject({ code: "forbidden" });
    // 人間が起票した、担当していないタスクも整理できる。担当は人間のまま
    const t = await createTask(makeCtx(), USER, { title: "x" });
    expect(await transitionTask(makeCtx(), agent, t.id, "next", { projectId: p.id })).toMatchObject({
      status: "next",
      assigneeType: "user",
    });
    expect(await transitionTask(makeCtx(), agent, t.id, "later")).toMatchObject({ status: "later" });
  });

  it("完了・手放す・渡す・着手は、エージェントにはできない", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "x", projectId: p.id, status: "next" });
    for (const to of ["done", "dropped", "standby", "doing"] as const) {
      await expect(transitionTask(makeCtx(), agent, t.id, to)).rejects.toMatchObject({ code: "forbidden" });
    }
  });
});
