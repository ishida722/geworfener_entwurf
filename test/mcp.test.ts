import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { putContext } from "../src/domain/contexts";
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
      "get_context",
      "get_task",
      "list_context",
      "list_next",
      "list_standby",
      "return_task",
      "submit_for_review",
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
    expect(res.text).toMatch(/^conflict:/);

    const empty = await call(client, "claim_task");
    expect(empty.json()).toEqual({ message: "取得できるタスクはありません" });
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

  it("担当していないタスクにもコメントできる", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const t = await createTask(makeCtx(), USER, { title: "人間のタスク", projectId: p.id, status: "next" });
    const client = await connect(agent.token);
    const res = await call(client, "add_comment", { taskId: t.id, body: "補足です" });
    expect(res.isError).toBe(false);
    expect((await getTaskDetail(makeCtx(), t.id)).comments).toMatchObject([{ body: "補足です", authorType: "agent" }]);
  });
});
