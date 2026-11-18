import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { CfWorkerJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/cfworker";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { createTask } from "../src/domain/tasks";
import app from "../src/index";
import { makeAgent, makeCtx, makeProject } from "./helpers";

const devEnv = { ...env, DEV_USER_AUTH: "true" };

function call(path: string, init: RequestInit & { json?: unknown; token?: string } = {}) {
  const headers = new Headers(init.headers);
  if (init.json !== undefined) headers.set("Content-Type", "application/json");
  if (init.token) headers.set("Authorization", `Bearer ${init.token}`);
  return app.request(
    `/api${path}`,
    { ...init, headers, body: init.json !== undefined ? JSON.stringify(init.json) : init.body },
    devEnv,
  );
}

function upload(path: string, file: File, description = "仕様を確認するときに読む") {
  const form = new FormData();
  form.set("file", file);
  form.set("description", description);
  return call(path, { method: "PUT", body: form });
}

async function makeTask() {
  const p = await makeProject();
  const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
  return { project: p, task: t };
}

const textFile = (body = "# 仕様\n本文", name = "仕様書.md") =>
  new File([body], name, { type: "text/markdown" });

describe("Context のファイル", () => {
  it("アップロードしたファイルを取得できる", async () => {
    const { task } = await makeTask();
    const res = await upload(`/tasks/${task.id}/contexts/spec/file`, textFile());
    expect(res.status).toBe(200);
    const saved = (await res.json()) as { kind: string; value: string };
    expect(saved.kind).toBe("file");
    expect(saved.value).toMatch(/^files\/.+\/仕様書\.md$/);

    const own = await call(`/tasks/${task.id}/contexts/spec/file`);
    expect(own.status).toBe(200);
    expect(await own.text()).toBe("# 仕様\n本文");
    expect(own.headers.get("Content-Type")).toBe("text/markdown");
    expect(own.headers.get("Content-Security-Policy")).toBe("sandbox");
    expect(own.headers.get("Content-Disposition")).toBe(
      `inline; filename*=UTF-8''${encodeURIComponent("仕様書.md")}`,
    );

    const download = await call(`/tasks/${task.id}/effective-contexts/spec/file?download=1`);
    expect(download.headers.get("Content-Disposition")).toMatch(/^attachment;/);
    expect(await download.text()).toBe("# 仕様\n本文");
  });

  it("プロジェクトのファイルをタスクから取得できる(エージェントも可)", async () => {
    const { project, task } = await makeTask();
    await upload(`/projects/${project.id}/contexts/design/file`, textFile("設計", "design.txt"));
    const agent = await makeAgent();
    const res = await call(`/tasks/${task.id}/effective-contexts/design/file`, { token: agent.token });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("設計");
  });

  it("置き換え・text への上書き・削除で古いファイルを消す", async () => {
    const { task } = await makeTask();
    const first = (await (await upload(`/tasks/${task.id}/contexts/spec/file`, textFile("v1"))).json()) as {
      value: string;
    };
    const second = (await (await upload(`/tasks/${task.id}/contexts/spec/file`, textFile("v2"))).json()) as {
      value: string;
    };
    expect(await env.FILES.head(first.value)).toBeNull();
    expect(await env.FILES.head(second.value)).not.toBeNull();

    await call(`/tasks/${task.id}/contexts/spec`, {
      method: "PUT",
      json: { kind: "text", value: "テキストに変更", description: "d" },
    });
    expect(await env.FILES.head(second.value)).toBeNull();

    const third = (await (await upload(`/tasks/${task.id}/contexts/spec/file`, textFile("v3"))).json()) as {
      value: string;
    };
    expect((await call(`/tasks/${task.id}/contexts/spec`, { method: "DELETE" })).status).toBe(204);
    expect(await env.FILES.head(third.value)).toBeNull();
  });

  it("不正な入力を拒否する", async () => {
    const { task } = await makeTask();
    // file は JSON では作れない
    const json = await call(`/tasks/${task.id}/contexts/spec`, {
      method: "PUT",
      json: { kind: "file", value: "/tmp/x", description: "d" },
    });
    expect(json.status).toBe(400);

    expect((await upload(`/tasks/${task.id}/contexts/spec/file`, new File([], "empty.txt"))).status).toBe(400);
    expect((await upload(`/tasks/nope/contexts/spec/file`, textFile())).status).toBe(404);

    // text の Context はファイルとして取得できない
    await call(`/tasks/${task.id}/contexts/memo`, {
      method: "PUT",
      json: { kind: "text", value: "x", description: "d" },
    });
    expect((await call(`/tasks/${task.id}/contexts/memo/file`)).status).toBe(400);
  });

  it("説明(いつ必要か)は省略できる", async () => {
    const { task } = await makeTask();
    const file = await upload(`/tasks/${task.id}/contexts/spec/file`, textFile(), "");
    expect(await file.json()).toMatchObject({ key: "spec", description: "" });
    const text = await call(`/tasks/${task.id}/contexts/repo`, {
      method: "PUT",
      json: { kind: "url", value: "https://example.com/repo" },
    });
    expect(text.status).toBe(200);
    expect(await text.json()).toMatchObject({ key: "repo", description: "" });
  });

  it("エージェントはアップロードできない", async () => {
    const { task } = await makeTask();
    const agent = await makeAgent();
    const form = new FormData();
    form.set("file", textFile());
    form.set("description", "d");
    const res = await call(`/tasks/${task.id}/contexts/spec/file`, { method: "PUT", body: form, token: agent.token });
    expect(res.status).toBe(403);
  });

  it("MCP の get_context はファイルの中身を返す", async () => {
    const { task } = await makeTask();
    await upload(`/tasks/${task.id}/contexts/spec/file`, textFile());
    await upload(
      `/tasks/${task.id}/contexts/shot/file`,
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "shot.png", { type: "image/png" }),
    );
    const agent = await makeAgent();
    const client = new Client(
      { name: "test", version: "0.0.0" },
      { jsonSchemaValidator: new CfWorkerJsonSchemaValidator() },
    );
    await client.connect(
      new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
        requestInit: { headers: { Authorization: `Bearer ${agent.token}` } },
        fetch: async (input, init) =>
          app.request(input instanceof URL ? input.href : input, init, { ...env, DEV_USER_AUTH: "false" }),
      }),
    );

    const text = (await client.callTool({ name: "get_context", arguments: { taskId: task.id, key: "spec" } })) as CallToolResult;
    expect(text.content[1]).toEqual({ type: "text", text: "# 仕様\n本文" });

    const image = (await client.callTool({ name: "get_context", arguments: { taskId: task.id, key: "shot" } })) as CallToolResult;
    expect(image.content[1]).toEqual({ type: "image", data: btoa("\x89PNG"), mimeType: "image/png" });
  });
});
