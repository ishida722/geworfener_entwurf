import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const PROJECT_STATUSES = ["active", "paused", "someday", "done", "dropped"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const TASK_STATUSES = [
  "inbox",
  "later",
  "next",
  "standby",
  "doing",
  "in_review",
  "done",
  "dropped",
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const ACTOR_TYPES = ["user", "agent"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const CONTEXT_OWNER_TYPES = ["project", "task"] as const;
export type ContextOwnerType = (typeof CONTEXT_OWNER_TYPES)[number];

export const CONTEXT_KINDS = ["text", "url", "file"] as const;
export type ContextKind = (typeof CONTEXT_KINDS)[number];

const inList = (values: readonly string[]) =>
  sql.raw(values.map((v) => `'${v}'`).join(", "));

export const project = sqliteTable(
  "project",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    completionCondition: text("completion_condition"),
    // 時系列に関係ない説明(背景・前提・方針など)。時系列のメモは project_note に書く
    description: text("description"),
    status: text("status", { enum: PROJECT_STATUSES }).notNull().default("active"),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check("project_status_check", sql`${t.status} IN (${inList(PROJECT_STATUSES)})`),
    // 既定プロジェクト以外は完了条件を持つ。既定プロジェクトは常に active
    check(
      "project_default_check",
      sql`(${t.isDefault} = 0 AND ${t.completionCondition} IS NOT NULL) OR (${t.isDefault} = 1 AND ${t.status} = 'active')`,
    ),
    uniqueIndex("project_single_default").on(t.isDefault).where(sql`${t.isDefault} = 1`),
  ],
);

export const agent = sqliteTable("agent", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // Access 経由(Managed OAuth)で自動登録したエージェントは、使われないランダムな値のハッシュを持つ
  tokenHash: text("token_hash").notNull().unique(),
  // Cloudflare Access の利用者(JWT の email、なければ common_name / sub)。Bearer トークンで登録したものは NULL
  accessSubject: text("access_subject").unique(),
  createdAt: text("created_at").notNull(),
});

export const task = sqliteTable(
  "task",
  {
    id: text("id").primaryKey(),
    title: text("title").notNull(),
    projectId: text("project_id").references(() => project.id),
    status: text("status", { enum: TASK_STATUSES }).notNull().default("inbox"),
    assigneeType: text("assignee_type", { enum: ACTOR_TYPES }).notNull().default("user"),
    // user のときは "me"。agent のときに NULL ならどのエージェントでも取得できる
    assigneeId: text("assignee_id"),
    dueOn: text("due_on"),
    scheduledOn: text("scheduled_on"),
    completedAt: text("completed_at"),
    // 並び順(優先順位)。小さいほど上。状態をまたいだ全体で一つの順序を持ち、各列ではその相対順で並べる
    position: real("position").notNull().default(0),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check("task_status_check", sql`${t.status} IN (${inList(TASK_STATUSES)})`),
    check("task_assignee_type_check", sql`${t.assigneeType} IN (${inList(ACTOR_TYPES)})`),
    check(
      "task_project_required",
      sql`${t.status} IN ('inbox', 'dropped') OR ${t.projectId} IS NOT NULL`,
    ),
    check(
      "task_agent_only_states",
      sql`${t.status} NOT IN ('standby', 'in_review') OR ${t.assigneeType} = 'agent'`,
    ),
    check(
      "task_completed_at",
      sql`(${t.status} = 'done') = (${t.completedAt} IS NOT NULL)`,
    ),
    index("task_status_idx").on(t.status),
    index("task_project_idx").on(t.projectId),
    index("task_status_position_idx").on(t.status, t.position),
  ],
);

export const context = sqliteTable(
  "context",
  {
    id: text("id").primaryKey(),
    ownerType: text("owner_type", { enum: CONTEXT_OWNER_TYPES }).notNull(),
    ownerId: text("owner_id").notNull(),
    key: text("key").notNull(),
    kind: text("kind", { enum: CONTEXT_KINDS }).notNull(),
    value: text("value").notNull(),
    description: text("description").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check("context_owner_type_check", sql`${t.ownerType} IN (${inList(CONTEXT_OWNER_TYPES)})`),
    check("context_kind_check", sql`${t.kind} IN (${inList(CONTEXT_KINDS)})`),
    uniqueIndex("context_owner_key").on(t.ownerType, t.ownerId, t.key),
  ],
);

export const comment = sqliteTable(
  "comment",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    authorType: text("author_type", { enum: ACTOR_TYPES }).notNull(),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
    // 編集した日時。編集していなければ NULL
    updatedAt: text("updated_at"),
  },
  (t) => [
    check("comment_author_type_check", sql`${t.authorType} IN (${inList(ACTOR_TYPES)})`),
    index("comment_task_idx").on(t.taskId),
  ],
);

// プロジェクトの状況を時系列で書き足していくメモ。誤字の修正などのため編集・削除できる
export const projectNote = sqliteTable(
  "project_note",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => project.id),
    authorType: text("author_type", { enum: ACTOR_TYPES }).notNull(),
    authorId: text("author_id").notNull(),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    check("project_note_author_type_check", sql`${t.authorType} IN (${inList(ACTOR_TYPES)})`),
    index("project_note_project_idx").on(t.projectId, t.createdAt),
  ],
);

export const taskEvent = sqliteTable(
  "task_event",
  {
    id: text("id").primaryKey(),
    taskId: text("task_id")
      .notNull()
      .references(() => task.id),
    // 作成時は NULL
    fromStatus: text("from_status", { enum: TASK_STATUSES }),
    toStatus: text("to_status", { enum: TASK_STATUSES }).notNull(),
    actorType: text("actor_type", { enum: ACTOR_TYPES }).notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => [
    check("task_event_actor_type_check", sql`${t.actorType} IN (${inList(ACTOR_TYPES)})`),
    index("task_event_task_idx").on(t.taskId),
  ],
);

export type Project = typeof project.$inferSelect;
export type Task = typeof task.$inferSelect;
export type Context = typeof context.$inferSelect;
export type Comment = typeof comment.$inferSelect;
export type ProjectNote = typeof projectNote.$inferSelect;
export type TaskEvent = typeof taskEvent.$inferSelect;
export type Agent = typeof agent.$inferSelect;
