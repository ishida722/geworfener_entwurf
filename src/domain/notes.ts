import { and, desc, eq } from "drizzle-orm";
import { projectNote, type ProjectNote } from "../db/schema";
import type { Actor } from "./actor";
import { newId, type DomainContext } from "./context";
import { DomainError } from "./errors";
import { getProjectOrThrow } from "./projects";

// 新しいものから返す
export async function listProjectNotes(ctx: DomainContext, projectId: string) {
  await getProjectOrThrow(ctx, projectId);
  return ctx.db
    .select()
    .from(projectNote)
    .where(eq(projectNote.projectId, projectId))
    .orderBy(desc(projectNote.createdAt));
}

export async function addProjectNote(
  ctx: DomainContext,
  actor: Actor,
  projectId: string,
  body: string,
): Promise<ProjectNote> {
  await getProjectOrThrow(ctx, projectId);
  const now = ctx.now.toISOString();
  const [created] = await ctx.db
    .insert(projectNote)
    .values({
      id: newId(),
      projectId,
      authorType: actor.type,
      authorId: actor.id,
      body,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return created!;
}

export async function updateProjectNote(
  ctx: DomainContext,
  projectId: string,
  noteId: string,
  body: string,
): Promise<ProjectNote> {
  const [updated] = await ctx.db
    .update(projectNote)
    .set({ body, updatedAt: ctx.now.toISOString() })
    .where(and(eq(projectNote.id, noteId), eq(projectNote.projectId, projectId)))
    .returning();
  if (!updated) throw notFound(noteId);
  return updated;
}

export async function deleteProjectNote(ctx: DomainContext, projectId: string, noteId: string) {
  const deleted = await ctx.db
    .delete(projectNote)
    .where(and(eq(projectNote.id, noteId), eq(projectNote.projectId, projectId)))
    .returning({ id: projectNote.id });
  if (deleted.length === 0) throw notFound(noteId);
}

const notFound = (noteId: string) => new DomainError("not_found", `メモが見つかりません: ${noteId}`);
