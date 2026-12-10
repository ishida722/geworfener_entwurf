import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { getTaskContext, listTaskContexts, putContext } from "../src/domain/contexts";
import { updateProject } from "../src/domain/projects";
import { createTask } from "../src/domain/tasks";
import { claimTask, transitionTask } from "../src/domain/transitions";
import { humanView, inboxView, nextView, todayView } from "../src/domain/views";
import { getWarnings } from "../src/domain/warnings";
import { makeAgent, makeCtx, makeProject } from "./helpers";

describe("ビュー", () => {
  it("next ビューは someday に移すと消え、active に戻すと復活する", async () => {
    const p = await makeProject();
    await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
    expect(await nextView(makeCtx())).toHaveLength(1);

    await updateProject(makeCtx(), p.id, { status: "someday" });
    expect(await nextView(makeCtx())).toHaveLength(0);

    await updateProject(makeCtx(), p.id, { status: "active" });
    expect((await nextView(makeCtx()))[0]?.projectName).toBe("P1");
  });

  it("人間のビューにはエージェントの in_review も入る", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    await createTask(makeCtx(), USER, { title: "mine", projectId: p.id, status: "next" });
    const t = await createTask(makeCtx(), USER, { title: "agent", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "standby", { agentId: agent.id });
    expect((await humanView(makeCtx())).map((x) => x.title)).toEqual(["mine"]);

    await claimTask(makeCtx(), agent, t.id);
    await transitionTask(makeCtx(), agent, t.id, "in_review");
    expect((await humanView(makeCtx())).map((x) => x.title).sort()).toEqual(["agent", "mine"]);
  });

  it("inbox ビューは inbox のまま紐付けたプロジェクトを返す(画面の選択の初期値に使う)", async () => {
    const p = await makeProject();
    await createTask(makeCtx(), USER, { title: "linked", projectId: p.id });
    await createTask(makeCtx(), USER, { title: "unlinked" });
    const rows = await inboxView(makeCtx());
    expect(rows.map((t) => [t.title, t.projectId, t.projectName])).toEqual([
      ["linked", p.id, "P1"],
      ["unlinked", null, null],
    ]);
  });

  it("今日のビューは過ぎた実行日を含み、未来は含まない", async () => {
    const p = await makeProject();
    for (const [title, scheduledOn] of [
      ["past", "2026-10-18"],
      ["today", "2026-10-20"],
      ["future", "2026-10-21"],
    ] as const) {
      await createTask(makeCtx(), USER, { title, projectId: p.id, status: "next", scheduledOn });
    }
    expect((await todayView(makeCtx())).map((t) => t.title)).toEqual(["past", "today"]);
  });
});

describe("警告", () => {
  it("進行中のタスクがない active プロジェクトを検出する(既定プロジェクトは除く)", async () => {
    const stalled = await makeProject("stalled");
    const moving = await makeProject("moving");
    await createTask(makeCtx(), USER, { title: "t", projectId: moving.id, status: "next" });
    await createTask(makeCtx(), USER, { title: "t", projectId: stalled.id, status: "later" });

    const w = await getWarnings(makeCtx());
    expect(w.stalledProjects.map((p) => p.name)).toEqual(["stalled"]);
  });

  it("締切より後の実行予定と、過ぎた実行予定を検出する", async () => {
    const p = await makeProject();
    await createTask(makeCtx(), USER, {
      title: "late",
      projectId: p.id,
      status: "next",
      dueOn: "2026-10-25",
      scheduledOn: "2026-10-26",
    });
    await createTask(makeCtx(), USER, {
      title: "overdue",
      projectId: p.id,
      status: "next",
      scheduledOn: "2026-10-19",
    });
    const w = await getWarnings(makeCtx());
    expect(w.scheduledAfterDue.map((t) => t.title)).toEqual(["late"]);
    expect(w.overdueSchedule.map((t) => t.title)).toEqual(["overdue"]);
  });

  it("done にしたプロジェクトに未完了タスクが残っていれば検出する", async () => {
    const p = await makeProject();
    await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
    await updateProject(makeCtx(), p.id, { status: "done" });
    expect((await getWarnings(makeCtx())).closedProjectsWithOpenTasks).toHaveLength(1);
  });
});

describe("Context", () => {
  it("タスクとプロジェクトの Context を合わせ、同じ key はタスク側を優先する", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
    await putContext(makeCtx(), "project", p.id, "repo", {
      kind: "url",
      value: "https://example.com/repo",
      description: "コードを触るとき",
    });
    await putContext(makeCtx(), "project", p.id, "spec", {
      kind: "text",
      value: "プロジェクトの仕様",
      description: "仕様を確認するとき",
    });
    await putContext(makeCtx(), "task", t.id, "spec", {
      kind: "text",
      value: "タスク固有の仕様",
      description: "仕様を確認するとき",
    });

    const list = await listTaskContexts(makeCtx(), t.id);
    expect(list).toEqual([
      { key: "repo", kind: "url", description: "コードを触るとき", ownerType: "project" },
      { key: "spec", kind: "text", description: "仕様を確認するとき", ownerType: "task" },
    ]);
    expect((await getTaskContext(makeCtx(), t.id, "spec")).value).toBe("タスク固有の仕様");
  });
});
