import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import app from "../src/index";
import { makeAgent, makeProject } from "./helpers";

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

describe("REST API", () => {
  it("認証がなければ 401", async () => {
    const res = await app.request("/api/views/next", {}, { ...env, DEV_USER_AUTH: "false" });
    expect(res.status).toBe(401);
  });

  it("inbox 追加 → next → エージェントに渡す → 取得 → レビュー提出 → 承認", async () => {
    const p = await makeProject();
    const agent = await makeAgent();

    const created = await call("/tasks", { method: "POST", json: { title: "調べもの" } });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };

    await call(`/tasks/${id}/transition`, { method: "POST", json: { to: "next", projectId: p.id } });
    await call(`/tasks/${id}/transition`, {
      method: "POST",
      json: { to: "standby", agentId: agent.id },
    });

    const claim = await call("/agent/claim", { method: "POST", token: agent.token });
    expect(await claim.json()).toMatchObject({ id, status: "doing" });

    const submit = await call(`/tasks/${id}/transition`, {
      method: "POST",
      token: agent.token,
      json: { to: "in_review", comment: "結果をまとめました" },
    });
    expect(submit.status).toBe(200);

    const review = await call("/views/in-review");
    expect(await review.json()).toHaveLength(1);

    const approve = await call(`/tasks/${id}/transition`, { method: "POST", json: { to: "done" } });
    expect(await approve.json()).toMatchObject({ status: "done" });
  });

  it("ドメインエラーと入力エラーを HTTP ステータスに変換する", async () => {
    const created = await call("/tasks", { method: "POST", json: { title: "x" } });
    const { id } = (await created.json()) as { id: string };

    const invalid = await call(`/tasks/${id}/transition`, { method: "POST", json: { to: "doing" } });
    expect(invalid.status).toBe(409);

    const bad = await call("/tasks", { method: "POST", json: { title: "" } });
    expect(bad.status).toBe(400);

    const missing = await call("/tasks/nope");
    expect(missing.status).toBe(404);
  });

  it("エージェントは人間専用の操作をできない", async () => {
    const agent = await makeAgent();
    const res = await call("/projects", {
      method: "POST",
      token: agent.token,
      json: { name: "x", completionCondition: "y" },
    });
    expect(res.status).toBe(403);
  });
});
