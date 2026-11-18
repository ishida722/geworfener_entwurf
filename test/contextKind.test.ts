import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { USER } from "../src/domain/actor";
import { detectContextKind } from "../src/domain/contextKind";
import { createTask } from "../src/domain/tasks";
import app from "../src/index";
import { makeCtx, makeProject } from "./helpers";

describe("Context の種類の自動判別", () => {
  it.each([
    ["https://github.com/ishida722/geworfener_entwurf", "url"],
    ["  http://localhost:5173/#/board \n", "url"],
    ["/Users/ishida/projects/foo", "text"],
    ["github.com/foo", "text"],
    ["javascript:alert(1)", "text"],
    ["https://example.com を見る", "text"],
    ["1行目\nhttps://example.com", "text"],
    ["", "text"],
  ])("%j は %s", (value, kind) => {
    expect(detectContextKind(value)).toBe(kind);
  });

  it("API で kind を省略すると値から判別する", async () => {
    const p = await makeProject();
    const t = await createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
    const put = (key: string, value: string) =>
      app.request(
        `/api/tasks/${t.id}/contexts/${key}`,
        { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ value }) },
        { ...env, DEV_USER_AUTH: "true" },
      );
    expect(await (await put("repo", "https://github.com/x/y")).json()).toMatchObject({ kind: "url" });
    expect(await (await put("memo", "メモです")).json()).toMatchObject({ kind: "text" });
  });
});
