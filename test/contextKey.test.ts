import { describe, expect, it } from "vitest";
import { context } from "../src/db/schema";
import { USER } from "../src/domain/actor";
import { deleteContext, getTaskContext, listOwnContexts, putContext, uploadContextFile } from "../src/domain/contexts";
import { newId } from "../src/domain/context";
import { createTask } from "../src/domain/tasks";
import { makeCtx, makeProject } from "./helpers";

// 見た目は同じ「ヒアリングシート」。グが 1 文字(NFC)か、ク + 結合用の濁点(NFD)か
const NFC = "ai-poc_ヒアリングシート_ver1".normalize("NFC");
const NFD = NFC.normalize("NFD");

async function makeTask() {
  const p = await makeProject();
  return createTask(makeCtx(), USER, { title: "t", projectId: p.id, status: "next" });
}

// NFC にそろえる前の保存を再現する
async function insertLegacy(taskId: string, key: string) {
  const now = new Date().toISOString();
  await makeCtx().db.insert(context).values({
    id: newId(),
    ownerType: "task",
    ownerId: taskId,
    key,
    kind: "text",
    value: "旧データ",
    description: "",
    createdAt: now,
    updatedAt: now,
  });
}

describe("Context の key の Unicode 正規化", () => {
  it("前提: NFC と NFD はバイト列が違う", () => {
    expect(NFC).not.toBe(NFD);
  });

  it("NFD で保存済みの key を NFC で取得・削除できる(get_context の不具合の再現)", async () => {
    const t = await makeTask();
    await insertLegacy(t.id, NFD);
    expect(await getTaskContext(makeCtx(), t.id, NFC)).toMatchObject({ value: "旧データ" });
    await deleteContext(makeCtx(), "task", t.id, NFC);
    expect(await listOwnContexts(makeCtx(), "task", t.id)).toEqual([]);
  });

  it("NFD の key で保存しても NFC で保存される", async () => {
    const t = await makeTask();
    const saved = await putContext(makeCtx(), "task", t.id, NFD, { kind: "text", value: "x", description: "" });
    expect(saved.key).toBe(NFC);
    const file = await uploadContextFile(makeCtx(), "task", t.id, "file", new File(["a"], `${NFD}.md`), "");
    expect(file.value.endsWith(`${NFC}.md`)).toBe(true);
  });

  it("NFD で保存済みの key を NFC で上書きすると、重複させずに同じ行を NFC に直す", async () => {
    const t = await makeTask();
    await insertLegacy(t.id, NFD);
    await putContext(makeCtx(), "task", t.id, NFC, { kind: "text", value: "新データ", description: "" });
    const rows = await listOwnContexts(makeCtx(), "task", t.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: NFC, value: "新データ" });
  });
});

describe("ファイルの種類", () => {
  it("種類が付いていないファイルは拡張子から推定する", async () => {
    const { resolveContentType } = await import("../src/domain/contexts");
    expect(resolveContentType("", "メモ.md")).toBe("text/markdown");
    expect(resolveContentType("application/octet-stream", "data.CSV")).toBe("text/csv");
    expect(resolveContentType("application/pdf", "x.md")).toBe("application/pdf");
    expect(resolveContentType(undefined, "data.bin")).toBe("application/octet-stream");
  });
});
