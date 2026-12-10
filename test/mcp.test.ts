import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { putContext } from "../src/domain/contexts";
import { updateProject } from "../src/domain/projects";
import { createTask, getTaskDetail } from "../src/domain/tasks";
import { transitionTask } from "../src/domain/transitions";
import app from "../src/index";
import { makeAgent, makeCtx, makeProject } from "./helpers";

async function connect(token?: string) {
  const client = new Client(
    { name: "test", version: "0.0.0" },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    requestInit: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    // Worker を直接呼ぶ
    fetch: async (input, init) =>
      app.request(input instanceof URL ? input.href : input, init, { ...env, DEV_USER_AUTH: "false" }),
  });
  await client.connect(transport);
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const text = result.content[0]?.type === "text" ? result.content[0].text : "";
  return { isError: result.isError ?? false, text, json: () => JSON.parse(text) };
}

describe("MCP", () => {
  it("トークンがなければ接続できない", async () => {
    await expect(connect()).rejects.toThrow();
  });

  it("ツールの一覧", async () => {
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_comment",
      "add_to_inbox",
      "claim_task",
      "create_project",
      "get_context",
      "get_task",
      "list_context",
      "list_next",
      "list_projects",
      "list_standby",
      "list_tasks",
      "return_task",
      "submit_for_review",
      "update_project",
      "update_task",
    ]);
  });

  it("エージェントが standby を取得し、Context を読み、レビューに出す", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "調査", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "standby", { agentId: agent.id, comment: "急ぎではない" });
    await putContext(makeCtx(), "project", p.id, "repo", {
      kind: "url",
      value: "https://example.com/repo",
      description: "コードを読むとき",
    });

    const client = await connect(agent.token);

    const standby = await call(client, "list_standby");
    expect(standby.json().map((x: { id: string }) => x.id)).toEqual([t.id]);

    const claimed = await call(client, "claim_task");
    expect(claimed.json()).toMatchObject({ id: t.id, status: "doing" });

    const detail = await call(client, "get_task", { taskId: t.id });
    expect(detail.json().comments[0].body).toBe("急ぎではない");

    const contexts = await call(client, "list_context", { taskId: t.id });
    expect(contexts.json()).toEqual([
      { key: "repo", kind: "url", description: "コードを読むとき", ownerType: "project" },
    ]);
    const repo = await call(client, "get_context", { taskId: t.id, key: "repo" });
    expect(repo.json().value).toBe("https://example.com/repo");

    const submitted = await call(client, "submit_for_review", { taskId: t.id, comment: "まとめました" });
    expect(submitted.json().status).toBe("in_review");

    const events = (await getTaskDetail(makeCtx(), t.id)).events;
    expect(events.at(-1)).toMatchObject({ toStatus: "in_review", actorType: "agent", actorId: agent.id });
  });

  it("ドメインのエラーはツールのエラー結果として返る", async () => {
    const p = await makeProject();
    const a1 = await makeAgent("a1");
    const a2 = await makeAgent("a2");
    const t = await createTask(makeCtx(), USER, { title: "x", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "standby", { agentId: a1.id });

    const client = await connect(a2.token);
    const res = await call(client, "claim_task", { taskId: t.id });
    expect(res.isError).toBe(true);
    expect(res.text).toMatch(/^forbidden: このタスクは他のエージェントに割り当てられています/);

    const empty = await call(client, "claim_task");
    expect(empty.json()).toEqual({ message: "取得できるタスクはありません" });
  });

  it("担当未指定で実行予定日が先のタスクも、taskId を指定して claim からレビューまで通る", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "x", projectId: p.id, status: "next", scheduledOn: "2099-01-01" });
    await transitionTask(makeCtx(), USER, t.id, "standby");

    const client = await connect(agent.token);
    expect((await call(client, "list_standby")).json()).toEqual([]);
    const claimed = await call(client, "claim_task", { taskId: t.id });
    expect(claimed.json()).toMatchObject({ status: "doing", assigneeId: agent.id });
    const submitted = await call(client, "submit_for_review", { taskId: t.id, comment: "確認しました" });
    expect(submitted.json()).toMatchObject({ status: "in_review" });
  });

  it("失敗したら理由を書いて standby に戻せる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "x", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "standby", { agentId: agent.id });

    const client = await connect(agent.token);
    await call(client, "claim_task", { taskId: t.id });
    const returned = await call(client, "return_task", { taskId: t.id, comment: "権限が足りない" });
    expect(returned.json().status).toBe("standby");
  });

  it("inbox への追加", async () => {
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const added = await call(client, "add_to_inbox", { title: "気づいたこと" });
    expect(added.json()).toMatchObject({ status: "inbox", title: "気づいたこと" });
    expect((await getTaskDetail(makeCtx(), added.json().id)).comments).toEqual([]);
  });

  it("inbox への追加で詳細を最初のコメントとして残せる", async () => {
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const added = await call(client, "add_to_inbox", { title: "不具合", body: "再現手順: ..." });
    const detail = await getTaskDetail(makeCtx(), added.json().id);
    expect(detail.comments).toMatchObject([{ body: "再現手順: ...", authorType: "agent", authorId: agent.id }]);
  });

  it("add_to_inbox でプロジェクト・締切・実行予定日を指定できる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const added = await call(client, "add_to_inbox", {
      title: "構成設計",
      projectId: p.id,
      dueOn: "2026-11-20",
      scheduledOn: "2026-11-19",
    });
    expect(added.json()).toMatchObject({ status: "inbox", projectId: p.id, dueOn: "2026-11-20", scheduledOn: "2026-11-19" });
  });

  it("list_projects でプロジェクトの ID を確認できる", async () => {
    const p = await makeProject("ブログ");
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const projects = (await call(client, "list_projects")).json() as { id: string; name: string }[];
    expect(projects).toContainEqual(expect.objectContaining({ id: p.id, name: "ブログ", status: "active" }));
  });

  it("create_project でプロジェクトを作り、そのまま起票に使える", async () => {
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const created = await call(client, "create_project", {
      name: "方法の習得",
      completionCondition: "手順を一人で再現できる",
      description: "背景メモ",
    });
    expect(created.isError).toBe(false);
    const p = created.json() as { id: string };
    expect(p).toMatchObject({ name: "方法の習得", completionCondition: "手順を一人で再現できる", description: "背景メモ", status: "active" });

    const added = await call(client, "add_to_inbox", { title: "最初の一歩", projectId: p.id });
    expect(added.json()).toMatchObject({ projectId: p.id });

    // 完了条件は必須。done はエージェントには選べない
    expect((await call(client, "create_project", { name: "x", completionCondition: " " })).isError).toBe(true);
    expect((await call(client, "create_project", { name: "x", completionCondition: "y", status: "done" })).isError).toBe(true);
  });

  it("update_project で名前・完了条件・状態(active / someday)を変えられる", async () => {
    const p = await makeProject("旧名");
    const agent = await makeAgent();
    const client = await connect(agent.token);
    const updated = await call(client, "update_project", {
      projectId: p.id,
      name: "新名",
      completionCondition: "新しい条件",
      status: "someday",
    });
    expect(updated.json()).toMatchObject({ id: p.id, name: "新名", completionCondition: "新しい条件", status: "someday" });

    expect((await call(client, "update_project", { projectId: p.id, status: "paused" })).json()).toMatchObject({ status: "paused" });
    expect((await call(client, "update_project", { projectId: p.id, status: "dropped" })).isError).toBe(true);
    // 既定プロジェクトの状態は変えられない
    const def = await call(client, "update_project", { projectId: "default", status: "someday" });
    expect(def.isError).toBe(true);
    expect(def.text).toContain("既定プロジェクト");
    // 人間が完了にしたプロジェクトは触れない
    await updateProject(makeCtx(), p.id, { status: "done" });
    const closed = await call(client, "update_project", { projectId: p.id, name: "x" });
    expect(closed.text).toContain("forbidden");
  });

  it("update_task でプロジェクトを付けて next に整理し、日付を変えられる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "未整理" });
    const client = await connect(agent.token);
    const updated = await call(client, "update_task", {
      taskId: t.id,
      projectId: p.id,
      dueOn: "2026-11-20",
      status: "next",
    });
    expect(updated.json()).toMatchObject({ status: "next", projectId: p.id, dueOn: "2026-11-20" });

    const cleared = await call(client, "update_task", { taskId: t.id, dueOn: null });
    expect(cleared.json()).toMatchObject({ status: "next", dueOn: null });

    // 状態は整理の範囲だけ
    const invalid = await call(client, "update_task", { taskId: t.id, status: "done" });
    expect(invalid.isError).toBe(true);
  });

  it("list_tasks で inbox のタスクも探せる", async () => {
    const agent = await makeAgent();
    await createTask(makeCtx(), USER, { title: "重複しそうなタスク" });
    const client = await connect(agent.token);
    const found = await call(client, "list_tasks", { statuses: ["inbox"], query: "重複" });
    expect(found.json()).toMatchObject([{ title: "重複しそうなタスク", status: "inbox" }]);
  });

  it("担当していないタスクにもコメントできる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "人間のタスク", projectId: p.id, status: "next" });
    const client = await connect(agent.token);
    const res = await call(client, "add_comment", { taskId: t.id, body: "補足です" });
    expect(res.isError).toBe(false);
    expect((await getTaskDetail(makeCtx(), t.id)).comments).toMatchObject([{ body: "補足です", authorType: "agent" }]);
  });
  it("taskId の代わりにパーマネント URL を受け付ける", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "URL で渡す", projectId: p.id, status: "next" });
    await transitionTask(makeCtx(), USER, t.id, "standby", { agentId: agent.id });
    const url = `https://example.ts.net/#/tasks/${t.id}`;

    const client = await connect(agent.token);
    expect((await call(client, "get_task", { taskId: url })).json()).toMatchObject({ id: t.id });
    expect((await call(client, "claim_task", { taskId: url })).json()).toMatchObject({ id: t.id, status: "doing" });
    expect((await call(client, "list_context", { taskId: url })).isError).toBe(false);
    expect((await call(client, "add_comment", { taskId: url, body: "URL から" })).isError).toBe(false);
    expect((await call(client, "update_task", { taskId: url, title: "URL で渡した" })).json()).toMatchObject({
      title: "URL で渡した",
    });
    const submitted = await call(client, "submit_for_review", { taskId: `http://localhost:5173/#/tasks/${t.id}` });
    expect(submitted.json()).toMatchObject({ id: t.id, status: "in_review" });
  });
});
