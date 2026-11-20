import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { authenticate, requireAgent, requireUser } from "../auth/middleware";
import type { AgentActor } from "../domain/actor";
import { createAgent, listAgents } from "../domain/agents";
import {
  deleteContext,
  getOwnContext,
  getTaskContext,
  listOwnContexts,
  listTaskContexts,
  putContext,
  readContextFile,
  uploadContextFile,
  type ContextFile,
} from "../domain/contexts";
import { boardView, moveTask } from "../domain/board";
import { detectContextKind } from "../domain/contextKind";
import { DomainError, type DomainErrorCode } from "../domain/errors";
import {
  addProjectNote,
  deleteProjectNote,
  listProjectNotes,
  updateProjectNote,
} from "../domain/notes";
import { createProject, getProjectOrThrow, listProjects, updateProject } from "../domain/projects";
import {
  addComment,
  createTask,
  deleteComment,
  getTaskDetail,
  updateComment,
  updateTask,
} from "../domain/tasks";
import { claimNextTask, claimTask, transitionTask } from "../domain/transitions";
import {
  humanView,
  inboxView,
  inReviewView,
  nextView,
  projectView,
  standbyViewFor,
  searchTasks,
  todayView,
} from "../domain/views";
import { getWarnings } from "../domain/warnings";
import type { AppEnv } from "../env";
import {
  commentSchema,
  createAgentSchema,
  createProjectSchema,
  createTaskSchema,
  moveSchema,
  noteSchema,
  putContextSchema,
  searchTasksQuerySchema,
  transitionSchema,
  uploadContextFileSchema,
  updateProjectSchema,
  updateTaskSchema,
} from "./schemas";

const STATUS_BY_CODE: Record<DomainErrorCode, ContentfulStatusCode> = {
  not_found: 404,
  invalid_transition: 409,
  conflict: 409,
  forbidden: 403,
  validation: 400,
};

// 検証エラーの形式を他のエラーとそろえる
const validate =
  <Target extends "json" | "form">(target: Target) =>
  <T extends z.ZodType>(schema: T) =>
    zValidator(target, schema, (result, c) => {
      if (!result.success) {
        return c.json({ error: "validation", issues: result.error.issues }, 400);
      }
    });
const json = validate("json");
const form = validate("form");

// アップロードされたファイルを返す。HTML などがアプリと同じオリジンで動かないように sandbox にする
function fileResponse(file: ContextFile, download: boolean): Response {
  const disposition = download ? "attachment" : "inline";
  return new Response(file.body, {
    headers: {
      "Content-Type": file.contentType,
      "Content-Length": String(file.size),
      "Content-Disposition": `${disposition}; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
      "Content-Security-Policy": "sandbox",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

const ownerType = z.enum(["projects", "tasks"]);
const toOwnerType = (s: z.infer<typeof ownerType>) => (s === "projects" ? "project" : "task");

export const api = new Hono<AppEnv>()
  .use(authenticate)

  // --- ビュー ---
  .get("/views/next", async (c) => c.json(await nextView(c.var.ctx)))
  .get("/views/human", async (c) => c.json(await humanView(c.var.ctx)))
  .get("/views/today", async (c) => c.json(await todayView(c.var.ctx)))
  .get("/views/inbox", async (c) => c.json(await inboxView(c.var.ctx)))
  .get("/views/in-review", async (c) => c.json(await inReviewView(c.var.ctx)))
  .get("/views/board", requireUser, async (c) => c.json(await boardView(c.var.ctx)))
  .get("/warnings", requireUser, async (c) => c.json(await getWarnings(c.var.ctx)))

  // --- プロジェクト ---
  .get("/projects", async (c) => c.json(await listProjects(c.var.ctx)))
  .post("/projects", requireUser, json(createProjectSchema), async (c) => {
    const input = c.req.valid("json");
    return c.json(await createProject(c.var.ctx, input), 201);
  })
  .get("/projects/:id", async (c) => c.json(await getProjectOrThrow(c.var.ctx, c.req.param("id"))))
  .patch("/projects/:id", requireUser, json(updateProjectSchema), async (c) => {
    const input = c.req.valid("json");
    return c.json(await updateProject(c.var.ctx, c.req.param("id"), input));
  })
  .get("/projects/:id/tasks", async (c) => c.json(await projectView(c.var.ctx, c.req.param("id"))))

  // --- プロジェクトの時系列メモ ---
  .get("/projects/:id/notes", async (c) =>
    c.json(await listProjectNotes(c.var.ctx, c.req.param("id"))),
  )
  .post("/projects/:id/notes", json(noteSchema), async (c) => {
    const { body } = c.req.valid("json");
    return c.json(await addProjectNote(c.var.ctx, c.var.actor, c.req.param("id"), body), 201);
  })
  .patch("/projects/:id/notes/:noteId", requireUser, json(noteSchema), async (c) => {
    const { body } = c.req.valid("json");
    const { id, noteId } = c.req.param();
    return c.json(await updateProjectNote(c.var.ctx, id, noteId, body));
  })
  .delete("/projects/:id/notes/:noteId", requireUser, async (c) => {
    const { id, noteId } = c.req.param();
    await deleteProjectNote(c.var.ctx, id, noteId);
    return c.body(null, 204);
  })

  // --- タスク ---
  // 状態・プロジェクト・キーワードで探す(すべての状態が対象)
  .get("/tasks", zValidator("query", searchTasksQuerySchema), async (c) => {
    const { status, projectId, q, limit } = c.req.valid("query");
    return c.json(await searchTasks(c.var.ctx, { statuses: status, projectId, query: q, limit }));
  })
  .post("/tasks", json(createTaskSchema), async (c) => {
    const input = c.req.valid("json");
    return c.json(await createTask(c.var.ctx, c.var.actor, input), 201);
  })
  .get("/tasks/:id", async (c) => c.json(await getTaskDetail(c.var.ctx, c.req.param("id"))))
  .patch("/tasks/:id", requireUser, json(updateTaskSchema), async (c) => {
    const input = c.req.valid("json");
    return c.json(await updateTask(c.var.ctx, c.req.param("id"), input));
  })
  .post("/tasks/:id/transition", json(transitionSchema), async (c) => {
    const { to, ...opts } = c.req.valid("json");
    return c.json(await transitionTask(c.var.ctx, c.var.actor, c.req.param("id"), to, opts));
  })
  // ボードでの移動(列の変更と並び替え)
  .post("/tasks/:id/move", requireUser, json(moveSchema), async (c) => {
    const input = c.req.valid("json");
    return c.json(await moveTask(c.var.ctx, c.var.actor, c.req.param("id"), input));
  })
  .post("/tasks/:id/comments", json(commentSchema), async (c) => {
    const { body } = c.req.valid("json");
    return c.json(await addComment(c.var.ctx, c.var.actor, c.req.param("id"), body), 201);
  })
  // 編集・削除は書いた本人のみ
  .patch("/tasks/:id/comments/:commentId", json(commentSchema), async (c) => {
    const { body } = c.req.valid("json");
    const { id, commentId } = c.req.param();
    return c.json(await updateComment(c.var.ctx, c.var.actor, id, commentId, body));
  })
  .delete("/tasks/:id/comments/:commentId", async (c) => {
    const { id, commentId } = c.req.param();
    await deleteComment(c.var.ctx, c.var.actor, id, commentId);
    return c.body(null, 204);
  })

  // --- Context ---
  // タスク実行時の Context(タスク + プロジェクト、key と description のみ)
  .get("/tasks/:id/effective-contexts", async (c) =>
    c.json(await listTaskContexts(c.var.ctx, c.req.param("id"))),
  )
  .get("/tasks/:id/effective-contexts/:key", async (c) =>
    c.json(await getTaskContext(c.var.ctx, c.req.param("id"), c.req.param("key"))),
  )
  // kind: file の本体。?download=1 で保存用に返す
  .get("/tasks/:id/effective-contexts/:key/file", async (c) => {
    const found = await getTaskContext(c.var.ctx, c.req.param("id"), c.req.param("key"));
    return fileResponse(await readContextFile(c.var.ctx, found), c.req.query("download") === "1");
  })
  .get("/:owner/:id/contexts", requireUser, async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    return c.json(await listOwnContexts(c.var.ctx, owner, c.req.param("id")));
  })
  .put("/:owner/:id/contexts/:key", requireUser, json(putContextSchema), async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    const { kind, ...input } = c.req.valid("json");
    return c.json(
      await putContext(c.var.ctx, owner, c.req.param("id"), c.req.param("key"), {
        ...input,
        kind: kind ?? detectContextKind(input.value),
      }),
    );
  })
  // multipart/form-data で file と description を送る。同じ key があれば置き換える
  .put("/:owner/:id/contexts/:key/file", requireUser, form(uploadContextFileSchema), async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    const { file, description } = c.req.valid("form");
    const { id, key } = c.req.param();
    return c.json(await uploadContextFile(c.var.ctx, owner, id, key, file, description));
  })
  .get("/:owner/:id/contexts/:key/file", requireUser, async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    const found = await getOwnContext(c.var.ctx, owner, c.req.param("id"), c.req.param("key"));
    return fileResponse(await readContextFile(c.var.ctx, found), c.req.query("download") === "1");
  })
  .delete("/:owner/:id/contexts/:key", requireUser, async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    await deleteContext(c.var.ctx, owner, c.req.param("id"), c.req.param("key"));
    return c.body(null, 204);
  })

  // --- エージェント ---
  .get("/agents", requireUser, async (c) => c.json(await listAgents(c.var.ctx)))
  .post("/agents", requireUser, json(createAgentSchema), async (c) => {
    const { name } = c.req.valid("json");
    return c.json(await createAgent(c.var.ctx, name), 201);
  })
  .get("/agent/standby", requireAgent, async (c) =>
    c.json(await standbyViewFor(c.var.ctx, c.var.actor as AgentActor)),
  )
  .post("/agent/claim", requireAgent, async (c) => {
    const claimed = await claimNextTask(c.var.ctx, c.var.actor as AgentActor);
    return claimed ? c.json(claimed) : c.body(null, 204);
  })
  .post("/agent/tasks/:id/claim", requireAgent, async (c) =>
    c.json(await claimTask(c.var.ctx, c.var.actor as AgentActor, c.req.param("id"))),
  )

  .onError((err, c) => {
    if (err instanceof DomainError) {
      return c.json({ error: err.code, message: err.message }, STATUS_BY_CODE[err.code]);
    }
    if (err instanceof z.ZodError) {
      return c.json({ error: "validation", issues: err.issues }, 400);
    }
    if (err instanceof SyntaxError) {
      return c.json({ error: "validation", message: "JSON が不正です" }, 400);
    }
    console.error(err);
    return c.json({ error: "internal", message: "内部エラー" }, 500);
  });
