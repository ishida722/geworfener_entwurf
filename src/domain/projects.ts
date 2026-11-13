import { eq } from "drizzle-orm";
import { project, type Project, type ProjectStatus } from "../db/schema";
import { newId, type DomainContext } from "./context";
import { DomainError, translateConstraintErrors } from "./errors";

export const listProjects = (ctx: DomainContext) =>
  ctx.db.select().from(project).orderBy(project.createdAt);

export async function getProjectOrThrow(ctx: DomainContext, id: string): Promise<Project> {
  const found = await ctx.db.query.project.findFirst({ where: eq(project.id, id) });
  if (!found) throw new DomainError("not_found", `プロジェクトが見つかりません: ${id}`);
  return found;
}

export type CreateProjectInput = {
  name: string;
  completionCondition: string;
  description?: string | null;
  status?: ProjectStatus;
};

export async function createProject(ctx: DomainContext, input: CreateProjectInput) {
  const now = ctx.now.toISOString();
  const [created] = await translateConstraintErrors(() =>
    ctx.db
      .insert(project)
      .values({
        id: newId(),
        name: input.name,
        completionCondition: input.completionCondition,
        description: input.description ?? null,
        status: input.status ?? "active",
        isDefault: false,
        createdAt: now,
        updatedAt: now,
      })
      .returning(),
  );
  return created!;
}

export type UpdateProjectInput = Partial<CreateProjectInput>;

export async function updateProject(ctx: DomainContext, id: string, input: UpdateProjectInput) {
  const current = await getProjectOrThrow(ctx, id);
  if (current.isDefault && (input.status !== undefined || input.completionCondition !== undefined)) {
    throw new DomainError("validation", "既定プロジェクトの状態・完了条件は変更できません");
  }
  const [updated] = await translateConstraintErrors(() =>
    ctx.db
      .update(project)
      .set({ ...input, updatedAt: ctx.now.toISOString() })
      .where(eq(project.id, id))
      .returning(),
  );
  return updated!;
}
