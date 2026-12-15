import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { z } from "zod";
import type { Actor, AgentActor } from "../domain/actor";
import type { DomainContext } from "../domain/context";
import { parseTaskRef } from "../domain/taskRef";
import { getTaskContext, listTaskContexts, readContextFile, type ContextFile } from "../domain/contexts";
import { DomainError } from "../domain/errors";
import { createProject, getProjectOrThrow, listProjects, updateProject } from "../domain/projects";
import { addComment, createTask, editTask, getTaskDetail } from "../domain/tasks";
import { claimNextTask, claimTask, transitionTask } from "../domain/transitions";
import { nextView, SEARCH_LIMIT_MAX, searchTasks, standbyViewFor } from "../domain/views";
import { TASK_STATUSES, type ProjectStatus } from "../db/schema";

const AGENT_PROJECT_STATUSES = ["active", "paused", "someday"] as const;
const CLOSED_PROJECT_STATUSES: readonly ProjectStatus[] = ["done", "dropped"];

// MCP のツールは REST と同じドメインモジュールを呼ぶ。actor は認証済みのものだけを使う
export function createMcpServer(ctx: DomainContext, actor: Actor): McpServer {
  const server = new McpServer(
    { name: "entwurf", version: "0.1.0" },
    { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
  );

  // ID の代わりにパーマネント URL(<origin>/#/tasks/<ID>)も受け付け、ID を取り出して扱う
  const taskId = z.string().min(1).transform(parseTaskRef).describe("タスクID、またはタスクのパーマネント URL(…/#/tasks/<ID>)");
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD 形式で指定してください");
  const projectId = z.string().describe("プロジェクト ID(list_projects で確認できる)");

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
        "standby のタスクを取得して doing にする。taskId を省略すると取得できる先頭のタスクを取る(実行予定日が今日以前のもの)。taskId を指定すれば実行予定日より前でも取得できる。取得できないときはエラーに理由が書かれる。取得したら get_task でコメント(差し戻し理由など)を確認すること",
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
      description:
        "作業を終えて人間のレビューに出す(doing → in_review)。何をしたかを comment に書く。PR を作った場合は PR の URL(https://github.com/<owner>/<repo>/pull/<番号>)を comment に含めると、レビュー画面にリンクとして表示される",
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
        projectId: projectId.optional(),
        dueOn: date.optional().describe("締切(YYYY-MM-DD)"),
        scheduledOn: date.optional().describe("実行予定日(YYYY-MM-DD)"),
      },
    },
    (input) => run(() => createTask(ctx, actor, input)),
  );

  server.registerTool(
    "list_next",
    {
      description: "全プロジェクト横断の next(次の一手)の一覧",
      annotations: { readOnlyHint: true },
    },
    () => run(() => nextView(ctx)),
  );

  server.registerTool(
    "list_projects",
    {
      description: "プロジェクトの一覧(ID・名前・状態・完了条件)。タスクのプロジェクトを ID で指定するときに使う",
      annotations: { readOnlyHint: true },
    },
    () =>
      run(async () =>
        (await listProjects(ctx)).map(({ id, name, status, completionCondition, isDefault }) => ({
          id,
          name,
          status,
          completionCondition,
          isDefault,
        })),
      ),
  );

  // 完了(done)・手放す(dropped)は人間が判断するので、エージェントが選べる状態は進行中といつかに限る
  const agentProjectStatus = z
    .enum(AGENT_PROJECT_STATUSES)
    .describe("状態。active(進行中)/ paused(一時停止。次の一手のタスクがないときだけ。次の一手ができると進行中に戻る)/ someday(いつか)。完了・手放すは人間が行う");
  const projectFields = {
    name: z.string().trim().min(1).describe("プロジェクト名"),
    completionCondition: z.string().trim().min(1).describe("完了条件(何が満たされたら終わりか)"),
    description: z.string().nullable().optional().describe("背景・前提・方針など、時系列に関係ない説明(任意)"),
  };

  server.registerTool(
    "create_project",
    {
      description:
        "プロジェクトを作成する。名前と完了条件は必須。作成したプロジェクトの ID は add_to_inbox や update_task の projectId に使える。作成前に list_projects で重複がないか確認すること",
      inputSchema: { ...projectFields, status: agentProjectStatus.optional() },
    },
    (input) => run(() => createProject(ctx, input)),
  );

  server.registerTool(
    "update_project",
    {
      description:
        "プロジェクトの名前・完了条件・説明・状態を変更する。指定した項目だけ変わる。状態は active(進行中)/ paused(一時停止)/ someday(いつか)だけ変更でき、完了・手放すは人間が行う",
      inputSchema: {
        projectId: z.string().min(1).describe("プロジェクト ID(list_projects で確認できる)"),
        name: projectFields.name.optional(),
        completionCondition: projectFields.completionCondition.optional(),
        description: projectFields.description,
        status: agentProjectStatus.optional(),
      },
    },
    ({ projectId, ...input }) =>
      run(async () => {
        const current = await getProjectOrThrow(ctx, projectId);
        if (CLOSED_PROJECT_STATUSES.includes(current.status)) {
          throw new DomainError("forbidden", "完了・手放したプロジェクトは人間が再開します");
        }
        return updateProject(ctx, projectId, input);
      }),
  );

  server.registerTool(
    "update_task",
    {
      description:
        "タスクのタイトル・プロジェクト・締切・実行予定日・状態を変更する。指定した項目だけ変わる。日付は null で消せる。状態は整理(inbox → later / next、later ⇄ next)だけ変更でき、完了・手放す・エージェントに渡す・着手は人間が行う。inbox から出すときはプロジェクトが必要(同時に projectId を指定してよい)",
      inputSchema: {
        taskId,
        title: z.string().min(1).optional(),
        projectId: projectId.nullable().optional().describe("プロジェクト ID。null で外す(inbox のときのみ)"),
        dueOn: date.nullable().optional().describe("締切(YYYY-MM-DD)。null で消す"),
        scheduledOn: date.nullable().optional().describe("実行予定日(YYYY-MM-DD)。null で消す"),
        status: z.enum(["inbox", "later", "next"]).optional().describe("later / next に整理する"),
      },
    },
    ({ taskId, ...input }) => run(() => editTask(ctx, actor, taskId, input)),
  );

  server.registerTool(
    "list_tasks",
    {
      description:
        "状態・プロジェクト・キーワードでタスクを一覧・検索する。inbox や完了を含むすべての状態が対象。新しく更新されたものから返す。タスクを追加する前の重複の確認にも使う",
      inputSchema: {
        statuses: z
          .array(z.enum(TASK_STATUSES))
          .optional()
          .describe("絞り込む状態(複数可)。省略時はすべて。inbox / later / next / standby / doing / in_review / done / dropped"),
        projectId: z
          .string()
          .nullable()
          .optional()
          .describe("プロジェクト ID で絞り込む。null ならプロジェクト未定のものだけ"),
        query: z.string().optional().describe("タイトルとコメント本文から探すキーワード(部分一致)"),
        limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional().describe("最大件数(既定 50)"),
      },
      annotations: { readOnlyHint: true },
    },
    (input) => run(() => searchTasks(ctx, input)),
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
