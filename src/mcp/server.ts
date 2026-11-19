import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { z } from "zod";
import type { Actor, AgentActor } from "../domain/actor";
import type { DomainContext } from "../domain/context";
import { getTaskContext, listTaskContexts, readContextFile, type ContextFile } from "../domain/contexts";
import { DomainError } from "../domain/errors";
import { addComment, createTask, getTaskDetail } from "../domain/tasks";
import { claimNextTask, claimTask, transitionTask } from "../domain/transitions";
import { nextView, standbyViewFor } from "../domain/views";

// MCP のツールは REST と同じドメインモジュールを呼ぶ。actor は認証済みのものだけを使う
export function createMcpServer(ctx: DomainContext, actor: Actor): McpServer {
  const server = new McpServer(
    { name: "entwurf", version: "0.1.0" },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );

  const taskId = z.string().describe("タスクID");

  server.registerTool(
    "list_standby",
    {
      description:
        "自分が取得できる standby のタスク一覧。自分宛てか担当未指定で、プロジェクトが active、実行予定日が今日以前のもの",
      annotations: { readOnlyHint: true },
    },
    () => run(() => standbyViewFor(ctx, asAgent(actor))),
  );

  server.registerTool(
    "claim_task",
    {
      description:
        "standby のタスクを取得して doing にする。taskId を省略すると取得できる先頭のタスクを取る。取得したら get_task でコメント(差し戻し理由など)を確認すること",
      inputSchema: { taskId: taskId.optional() },
    },
    ({ taskId }) =>
      run(async () => {
        const agent = asAgent(actor);
        if (taskId) return claimTask(ctx, agent, taskId);
        return (await claimNextTask(ctx, agent)) ?? { message: "取得できるタスクはありません" };
      }),
  );

  server.registerTool(
    "get_task",
    {
      description: "タスクの詳細、コメント、状態遷移の履歴",
      inputSchema: { taskId },
      annotations: { readOnlyHint: true },
    },
    ({ taskId }) => run(() => getTaskDetail(ctx, taskId)),
  );

  server.registerTool(
    "list_context",
    {
      description:
        "タスク実行に使える Context(タスク + 所属プロジェクト)の key と description の一覧。description(空なら key)を見て必要なものだけ get_context で取得する",
      inputSchema: { taskId },
      annotations: { readOnlyHint: true },
    },
    ({ taskId }) => run(() => listTaskContexts(ctx, taskId)),
  );

  server.registerTool(
    "get_context",
    {
      description:
        "Context の値を取得する。同じ key はタスク側がプロジェクト側より優先される。kind が file のときはファイルの中身を返す",
      inputSchema: { taskId, key: z.string() },
      annotations: { readOnlyHint: true },
    },
    async ({ taskId, key }) => {
      try {
        const { key: k, kind, value, description } = await getTaskContext(ctx, taskId, key);
        const meta = { key: k, kind, value, description };
        if (kind !== "file") return text(meta);
        const file = await readContextFile(ctx, { key: k, kind, value });
        return { content: [text(meta).content[0]!, await fileContent(file)] };
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "add_comment",
    {
      description:
        "タスクにコメントを残す。作業の経過や人間への質問に使う。担当に関係なく、どのタスクにもコメントできる",
      inputSchema: { taskId, body: z.string().min(1) },
    },
    ({ taskId, body }) => run(() => addComment(ctx, actor, taskId, body)),
  );

  server.registerTool(
    "submit_for_review",
    {
      description: "作業を終えて人間のレビューに出す(doing → in_review)。何をしたかを comment に書く",
      inputSchema: { taskId, comment: z.string().optional() },
    },
    ({ taskId, comment }) => run(() => transitionTask(ctx, actor, taskId, "in_review", { comment })),
  );

  server.registerTool(
    "return_task",
    {
      description:
        "作業を続けられないときに standby に戻す(doing → standby)。理由を comment に書く",
      inputSchema: { taskId, comment: z.string().min(1) },
    },
    ({ taskId, comment }) => run(() => transitionTask(ctx, actor, taskId, "standby", { comment })),
  );

  server.registerTool(
    "add_to_inbox",
    {
      description:
        "思いついたことや気づいたことを inbox にタスクとして追加する。経緯や再現手順などの詳細は body に書くと、最初のコメントとして残る",
      inputSchema: {
        title: z.string().min(1).describe("一行で分かるタイトル"),
        body: z.string().optional().describe("詳細(任意)。最初のコメントとして保存する"),
      },
    },
    ({ title, body }) => run(() => createTask(ctx, actor, { title, body })),
  );

  server.registerTool(
    "list_next",
    {
      description: "全プロジェクト横断の next(次の一手)の一覧",
      annotations: { readOnlyHint: true },
    },
    () => run(() => nextView(ctx)),
  );

  return server;
}

function asAgent(actor: Actor): AgentActor {
  if (actor.type !== "agent") {
    throw new DomainError("forbidden", "このツールはエージェントのみ使えます");
  }
  return actor;
}

// ドメインエラーはツールのエラー結果として返し、エージェントが読めるようにする
async function run(fn: () => Promise<unknown>): Promise<CallToolResult> {
  try {
    return text(await fn());
  } catch (e) {
    return toolError(e);
  }
}

const text = (value: unknown) =>
  ({ content: [{ type: "text", text: JSON.stringify(value) }] }) satisfies CallToolResult;

function toolError(e: unknown): CallToolResult {
  if (e instanceof DomainError) {
    return { content: [{ type: "text", text: `${e.code}: ${e.message}` }], isError: true };
  }
  throw e;
}

// MCP で中身を返すファイルの上限。超えるものはメタ情報だけ返す
const MAX_MCP_FILE_BYTES = 10 * 1024 * 1024;
const TEXT_TYPES = /^(text\/|application\/(json|xml|yaml|x-yaml|javascript|toml|x-sh))/;

async function fileContent(file: ContextFile): Promise<CallToolResult["content"][number]> {
  if (file.size > MAX_MCP_FILE_BYTES) {
    await file.body.cancel();
    return {
      type: "text",
      text: `${file.fileName} は ${file.size} バイトあり、大きすぎるため中身を返せません`,
    };
  }
  const bytes = new Uint8Array(await new Response(file.body).arrayBuffer());
  if (TEXT_TYPES.test(file.contentType)) {
    return { type: "text", text: new TextDecoder().decode(bytes) };
  }
  if (file.contentType.startsWith("image/")) {
    return { type: "image", data: toBase64(bytes), mimeType: file.contentType };
  }
  return {
    type: "resource",
    resource: { uri: `file:///${encodeURIComponent(file.fileName)}`, mimeType: file.contentType, blob: toBase64(bytes) },
  };
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}
