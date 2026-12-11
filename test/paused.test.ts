import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { moveTask } from "../src/domain/board";
import { getProjectOrThrow, updateProject } from "../src/domain/projects";
import { createTask, updateTask } from "../src/domain/tasks";
import { transitionTask } from "../src/domain/transitions";
import { nextView } from "../src/domain/views";
import { getWarnings } from "../src/domain/warnings";
import { makeCtx, makeProject } from "./helpers";

const statusOf = async (id: string) => (await getProjectOrThrow(makeCtx(), id)).status;

async function pausedProject(name = "P1") {
  const p = await makeProject(name);
  await updateProject(makeCtx(), p.id, { status: "paused" });
  return p;
}

describe("プロジェクトの一時停止", () => {
  it("一時停止中のプロジェクトは止まったプロジェクトの警告に含めない", async () => {
    const p = await makeProject("止まった");
    const paused = await pausedProject("休止");
    await createTask(makeCtx(), USER, { title: "t", projectId: paused.id, status: "later" });

    const w = await getWarnings(makeCtx());
    expect(w.stalledProjects.map((x) => x.id)).toEqual([p.id]);
    expect(w.closedProjectsWithOpenTasks).toEqual([]);
  });

  it("次の一手のタスクが残っていると一時停止にできない", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
    await expect(updateProject(makeCtx(), p.id, { status: "paused" })).rejects.toMatchObject({ code: "validation" });

    // 後でに回せば一時停止にできる。後でのタスクは次のビューに出ない
    await transitionTask(makeCtx(), USER, t.id, "later");
    expect(await updateProject(makeCtx(), p.id, { status: "paused" })).toMatchObject({ status: "paused" });
    expect(await nextView(makeCtx())).toEqual([]);
  });

  it("既定プロジェクトは一時停止にできない", async () => {
    await expect(updateProject(makeCtx(), "default", { status: "paused" })).rejects.toMatchObject({
      code: "validation",
    });
  });

  it("next のタスクを起票すると進行中に戻る(inbox・後での起票では戻らない)", async () => {
    const p = await pausedProject();
    await createTask(makeCtx(), USER, { title: "a", projectId: p.id });
    await createTask(makeCtx(), USER, { title: "b", projectId: p.id, status: "later" });
    expect(await statusOf(p.id)).toBe("paused");

    await createTask(makeCtx(), USER, { title: "c", projectId: p.id, status: "next" });
    expect(await statusOf(p.id)).toBe("active");
  });

  it("後で → 次 の整理で進行中に戻る", async () => {
    const p = await pausedProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "later" });
    await transitionTask(makeCtx(), USER, t.id, "next");
    expect(await statusOf(p.id)).toBe("active");
  });

  it("inbox から直接エージェントに渡しても進行中に戻る", async () => {
    const p = await pausedProject();
    const t = await createTask(makeCtx(), USER, { title: "t" });
    await transitionTask(makeCtx(), USER, t.id, "standby", { projectId: p.id });
    expect(await statusOf(p.id)).toBe("active");
  });

  it("後でから着手しても進行中に戻る", async () => {
    const p = await pausedProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "later" });
    await transitionTask(makeCtx(), USER, t.id, "doing");
    expect(await statusOf(p.id)).toBe("active");
  });

  it("完了したタスクを再開すると進行中に戻る", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "done");
    await updateProject(makeCtx(), p.id, { status: "paused" });
    await transitionTask(makeCtx(), USER, t.id, "next");
    expect(await statusOf(p.id)).toBe("active");
  });

  it("別プロジェクトの次の一手を移してきたら進行中に戻る", async () => {
    const other = await makeProject("other");
    const p = await pausedProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: other.id, status: "next" });
    await updateTask(makeCtx(), t.id, { projectId: p.id });
    expect(await statusOf(p.id)).toBe("active");
  });

  it("ボードで次の列に移しても進行中に戻る", async () => {
    const p = await pausedProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "later" });
    await moveTask(makeCtx(), USER, t.id, { to: "next" });
    expect(await statusOf(p.id)).toBe("active");
  });

  it("他のプロジェクトのタスクの遷移では戻らない", async () => {
    const p = await pausedProject();
    const other = await makeProject("other");
    await createTask(makeCtx(), USER, { title: "t", projectId: other.id, status: "next" });
    expect(await statusOf(p.id)).toBe("paused");
  });
});
