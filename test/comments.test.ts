import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { addComment, createTask, deleteComment, getTaskDetail, updateComment } from "../src/domain/tasks";
import { transitionTask } from "../src/domain/transitions";
import { makeAgent, makeCtx, makeProject, NOW } from "./helpers";

async function setup() {
  const p = await makeProject();
  const agent = await makeAgent();
  const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
  await transitionTask(makeCtx(), USER, t.id, "standby", { agentId: agent.id });
  return { task: t, agent };
}

describe("コメントの編集・削除", () => {
  it("書いた本人は編集でき、編集日時が残る", async () => {
    const { task } = await setup();
    const c = await addComment(makeCtx(), USER, task.id, "誤字あり");
    expect(c.updatedAt).toBeNull();

    const later = new Date(NOW.getTime() + 60_000);
    const edited = await updateComment(makeCtx(later), USER, task.id, c.id, "修正済み");
    expect(edited).toMatchObject({ body: "修正済み", updatedAt: later.toISOString(), createdAt: c.createdAt });
  });

  it("書いた本人は削除できる", async () => {
    const { task } = await setup();
    const c = await addComment(makeCtx(), USER, task.id, "消す");
    await deleteComment(makeCtx(), USER, task.id, c.id);
    expect((await getTaskDetail(makeCtx(), task.id)).comments).toEqual([]);
  });

  it("他人のコメントは編集・削除できない", async () => {
    const { task, agent } = await setup();
    const byAgent = await addComment(makeCtx(), agent, task.id, "エージェントのコメント");
    const byUser = await addComment(makeCtx(), USER, task.id, "人間のコメント");
    await expect(updateComment(makeCtx(), USER, task.id, byAgent.id, "x")).rejects.toMatchObject({ code: "forbidden" });
    await expect(deleteComment(makeCtx(), USER, task.id, byAgent.id)).rejects.toMatchObject({ code: "forbidden" });
    await expect(deleteComment(makeCtx(), agent, task.id, byUser.id)).rejects.toMatchObject({ code: "forbidden" });
    // エージェントは自分のコメントを直せる
    expect(await updateComment(makeCtx(), agent, task.id, byAgent.id, "直した")).toMatchObject({ body: "直した" });
  });

  it("別のタスクの ID や存在しないコメントは not_found", async () => {
    const { task } = await setup();
    const other = await createTask(makeCtx(), USER, { title: "other" });
    const c = await addComment(makeCtx(), USER, task.id, "x");
    await expect(deleteComment(makeCtx(), USER, other.id, c.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(updateComment(makeCtx(), USER, task.id, "nope", "x")).rejects.toMatchObject({ code: "not_found" });
  });
});
