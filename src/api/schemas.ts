import { z } from "zod";
import { CONTEXT_KINDS, PROJECT_STATUSES, TASK_STATUSES } from "../db/schema";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "YYYY-MM-DD 形式で指定してください");

export const createTaskSchema = z.object({
  title: z.string().min(1),
  projectId: z.string().nullish(),
  status: z.enum(["inbox", "later", "next"]).optional(),
  dueOn: date.nullish(),
  scheduledOn: date.nullish(),
  // 起票と同時に残す詳細(最初のコメントになる)
  body: z.string().optional(),
});

export const updateTaskSchema = z.object({
  title: z.string().min(1).optional(),
  projectId: z.string().nullable().optional(),
  dueOn: date.nullable().optional(),
  scheduledOn: date.nullable().optional(),
});

export const transitionSchema = z.object({
  to: z.enum(TASK_STATUSES),
  projectId: z.string().optional(),
  agentId: z.string().nullable().optional(),
  comment: z.string().optional(),
});

// GET /api/tasks のクエリ。status はカンマ区切り、projectId=none でプロジェクト未定
export const searchTasksQuerySchema = z.object({
  status: z
    .string()
    .optional()
    .transform((s) => (s ? s.split(",").filter(Boolean) : undefined))
    .pipe(z.array(z.enum(TASK_STATUSES)).optional()),
  projectId: z
    .string()
    .optional()
    .transform((s) => (s === "none" ? null : s)),
  q: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const moveSchema = z.object({
  to: z.enum(TASK_STATUSES).optional(),
  prevId: z.string().nullish(),
  nextId: z.string().nullish(),
  projectId: z.string().optional(),
});

export const commentSchema = z.object({ body: z.string().trim().min(1) });

export const createProjectSchema = z.object({
  name: z.string().min(1),
  completionCondition: z.string().min(1),
  description: z.string().nullish(),
  status: z.enum(PROJECT_STATUSES).optional(),
});

export const updateProjectSchema = createProjectSchema.partial();

export const noteSchema = z.object({ body: z.string().trim().min(1) });

// file はアップロード(uploadContextFileSchema)で作る
export const putContextSchema = z.object({
  // 省略すると値から自動で判別する(1 行の http(s) URL なら url、それ以外は text)
  kind: z.enum(CONTEXT_KINDS).exclude(["file"]).optional(),
  value: z.string(),
  // 「いつ必要か」。key だけで十分なときは省略できる
  description: z.string().trim().default(""),
});

export const uploadContextFileSchema = z.object({
  file: z.instanceof(File, { message: "file を指定してください" }),
  description: z.string().trim().default(""),
});

export const createAgentSchema = z.object({ name: z.string().min(1) });
