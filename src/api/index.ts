import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { authenticate, requireAgent, requireUser } from "../auth/middleware";
import type { AgentActor } from "../domain/actor";
import { createAgent, listAgents } from "../domain/agents";
import {
  deleteContext,
  getTaskContext,
  listOwnContexts,
  listTaskContexts,
  putContext,
} from "../domain/contexts";
import { DomainError, type DomainErrorCode } from "../domain/errors";
import { createProject, getProjectOrThrow, listProjects, updateProject } from "../domain/projects";
import { addComment, createTask, getTaskDetail, updateTask } from "../domain/tasks";
import { claimNextTask, claimTask, transitionTask } from "../domain/transitions";
import {
  humanView,
  inboxView,
  inReviewView,
  nextView,
  projectView,
  standbyViewFor,
  todayView,
} from "../domain/views";
import { getWarnings } from "../domain/warnings";
import type { AppEnv } from "../env";
import {
  commentSchema,
  createAgentSchema,
  createProjectSchema,
  createTaskSchema,
  putContextSchema,
  transitionSchema,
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
  .get("/warnings", requireUser, async (c) => c.json(await getWarnings(c.var.ctx)))

  // --- プロジェクト ---
  .get("/projects", async (c) => c.json(await listProjects(c.var.ctx)))
  .post("/projects", requireUser, async (c) => {
    const input = createProjectSchema.parse(await c.req.json());
    return c.json(await createProject(c.var.ctx, input), 201);
  })
  .get("/projects/:id", async (c) => c.json(await getProjectOrThrow(c.var.ctx, c.req.param("id"))))
  .patch("/projects/:id", requireUser, async (c) => {
    const input = updateProjectSchema.parse(await c.req.json());
    return c.json(await updateProject(c.var.ctx, c.req.param("id"), input));
  })
  .get("/projects/:id/tasks", async (c) => c.json(await projectView(c.var.ctx, c.req.param("id"))))

  // --- タスク ---
  .post("/tasks", async (c) => {
    const input = createTaskSchema.parse(await c.req.json());
    return c.json(await createTask(c.var.ctx, c.var.actor, input), 201);
  })
  .get("/tasks/:id", async (c) => c.json(await getTaskDetail(c.var.ctx, c.req.param("id"))))
  .patch("/tasks/:id", requireUser, async (c) => {
    const input = updateTaskSchema.parse(await c.req.json());
    return c.json(await updateTask(c.var.ctx, c.req.param("id"), input));
  })
  .post("/tasks/:id/transition", async (c) => {
    const { to, ...opts } = transitionSchema.parse(await c.req.json());
    return c.json(await transitionTask(c.var.ctx, c.var.actor, c.req.param("id"), to, opts));
  })
  .post("/tasks/:id/comments", async (c) => {
    const { body } = commentSchema.parse(await c.req.json());
    return c.json(await addComment(c.var.ctx, c.var.actor, c.req.param("id"), body), 201);
  })

  // --- Context ---
  // タスク実行時の Context(タスク + プロジェクト、key と description のみ)
  .get("/tasks/:id/effective-contexts", async (c) =>
    c.json(await listTaskContexts(c.var.ctx, c.req.param("id"))),
  )
  .get("/tasks/:id/effective-contexts/:key", async (c) =>
    c.json(await getTaskContext(c.var.ctx, c.req.param("id"), c.req.param("key"))),
  )
  .get("/:owner/:id/contexts", requireUser, async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    return c.json(await listOwnContexts(c.var.ctx, owner, c.req.param("id")));
  })
  .put("/:owner/:id/contexts/:key", requireUser, async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    const input = putContextSchema.parse(await c.req.json());
    return c.json(await putContext(c.var.ctx, owner, c.req.param("id"), c.req.param("key"), input));
  })
  .delete("/:owner/:id/contexts/:key", requireUser, async (c) => {
    const owner = toOwnerType(ownerType.parse(c.req.param("owner")));
    await deleteContext(c.var.ctx, owner, c.req.param("id"), c.req.param("key"));
    return c.body(null, 204);
  })

  // --- エージェント ---
  .get("/agents", requireUser, async (c) => c.json(await listAgents(c.var.ctx)))
  .post("/agents", requireUser, async (c) => {
    const { name } = createAgentSchema.parse(await c.req.json());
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
