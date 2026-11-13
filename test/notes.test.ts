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

describe("プロジェクトのディスクリプション", () => {
  it("作成時に指定でき、後から更新・削除できる", async () => {
    const created = await call("/projects", {
      method: "POST",
      json: { name: "ブログ移行", completionCondition: "全記事が読める", description: "旧サーバーは年内で停止" },
    });
    const p = (await created.json()) as { id: string; description: string | null };
    expect(p.description).toBe("旧サーバーは年内で停止");

    const updated = await call(`/projects/${p.id}`, { method: "PATCH", json: { description: "変更" } });
    expect(await updated.json()).toMatchObject({ description: "変更" });

    const cleared = await call(`/projects/${p.id}`, { method: "PATCH", json: { description: null } });
    expect(await cleared.json()).toMatchObject({ description: null });
  });

  it("既定プロジェクトにも書ける", async () => {
    const res = await call("/projects/default", { method: "PATCH", json: { description: "雑多な単発作業" } });
    expect(res.status).toBe(200);
  });
});

describe("プロジェクトの時系列メモ", () => {
  it("追加したメモを新しい順に返す", async () => {
    const p = await makeProject();
    await call(`/projects/${p.id}/notes`, { method: "POST", json: { body: "1件目" } });
    await new Promise((r) => setTimeout(r, 5));
    const second = await call(`/projects/${p.id}/notes`, { method: "POST", json: { body: "2件目" } });
    expect(second.status).toBe(201);
    expect(await second.json()).toMatchObject({ authorType: "user", authorId: "me" });

    const list = (await (await call(`/projects/${p.id}/notes`)).json()) as { body: string }[];
    expect(list.map((n) => n.body)).toEqual(["2件目", "1件目"]);
  });

  it("人間は編集・削除できる", async () => {
    const p = await makeProject();
    const note = (await (
      await call(`/projects/${p.id}/notes`, { method: "POST", json: { body: "誤字あり" } })
    ).json()) as { id: string };

    const edited = await call(`/projects/${p.id}/notes/${note.id}`, { method: "PATCH", json: { body: "修正済み" } });
    expect(await edited.json()).toMatchObject({ body: "修正済み" });

    const del = await call(`/projects/${p.id}/notes/${note.id}`, { method: "DELETE" });
    expect(del.status).toBe(204);
    expect(await (await call(`/projects/${p.id}/notes`)).json()).toEqual([]);
  });

  it("エージェントは追加できるが、編集・削除はできない", async () => {
    const p = await makeProject();
    const agent = await makeAgent();
    const created = await call(`/projects/${p.id}/notes`, {
      method: "POST",
      token: agent.token,
      json: { body: "調査結果を共有" },
    });
    const note = (await created.json()) as { id: string; authorType: string; authorId: string };
    expect(note).toMatchObject({ authorType: "agent", authorId: agent.id });

    const edit = await call(`/projects/${p.id}/notes/${note.id}`, {
      method: "PATCH",
      token: agent.token,
      json: { body: "x" },
    });
    expect(edit.status).toBe(403);
  });

  it("空のメモ、存在しないプロジェクト・メモはエラー", async () => {
    const p = await makeProject();
    expect((await call(`/projects/${p.id}/notes`, { method: "POST", json: { body: "  " } })).status).toBe(400);
    expect((await call("/projects/nope/notes", { method: "POST", json: { body: "x" } })).status).toBe(404);
    expect((await call(`/projects/${p.id}/notes/nope`, { method: "DELETE" })).status).toBe(404);

    // 別プロジェクトの ID では操作できない
    const other = await makeProject("P2");
    const note = (await (
      await call(`/projects/${p.id}/notes`, { method: "POST", json: { body: "x" } })
    ).json()) as { id: string };
    expect((await call(`/projects/${other.id}/notes/${note.id}`, { method: "DELETE" })).status).toBe(404);
  });
});
