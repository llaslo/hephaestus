import { asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "./db/client.js";
import { operations, projectRepos, projects, requests, users, type Project, type User } from "./db/schema.js";
import { findSecrets } from "./gates/secrets.js";

export const MAX_PROJECT_CONTEXT_CHARS = 20_000;
export const MAX_PROJECT_REPOS = 30;

/** A repository as GitHub names it: owner/name. */
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;

/** What a person can set on a project. */
export const ProjectInputSchema = z.object({
  name: z.string().trim().min(1, "Give the project a name.").max(80, "Keep the name to 80 characters."),
  description: z.string().trim().max(500, "Keep the description to 500 characters."),
  context: z.string().trim().max(MAX_PROJECT_CONTEXT_CHARS, `Keep the context to ${MAX_PROJECT_CONTEXT_CHARS} characters.`),
  repos: z.array(z.string().trim().regex(REPO, "Write each repository as owner/name, one per line.")).max(MAX_PROJECT_REPOS, `A project can have up to ${MAX_PROJECT_REPOS} repositories.`),
  /** Where its issues go. Empty until chosen: briefs cannot be submitted to the project before then. */
  issuesRepo: z.string().trim().nullable(),
});
export type ProjectInput = z.infer<typeof ProjectInputSchema>;

/** The project cannot be saved as it is. The message is for the person who filled in the form. */
export class ProjectError extends Error {
  override readonly name = "ProjectError";
}

export interface ProjectView extends Project {
  repos: string[];
  owner: string | null;
}

const isId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);

/**
 * Check what a person typed. `publishable` lists the repositories this installation can publish issues to.
 * The description and context will be read by agents, and they are stored: neither may hold a credential.
 */
function checked(raw: unknown, publishable: string[]): ProjectInput {
  const parsed = ProjectInputSchema.safeParse(raw);
  if (!parsed.success) throw new ProjectError([...new Set(parsed.error.issues.map((i) => i.message))].join("\n"));
  const input = { ...parsed.data, repos: [...new Set(parsed.data.repos)], issuesRepo: parsed.data.issuesRepo || null };
  if (input.issuesRepo && !publishable.includes(input.issuesRepo)) throw new ProjectError(`Issues cannot be published to ${input.issuesRepo}: Hephaestus is not set up for that repository.`);
  if ([input.name, input.description, input.context].some((t) => findSecrets(t).length)) {
    throw new ProjectError("Remove the passwords, keys and email addresses: agents will read this, and they must never see them.");
  }
  return input;
}

const taken = (err: unknown) => /projects_name_uq/.test(`${(err as { constraint_name?: string }).constraint_name ?? ""} ${String((err as { cause?: unknown }).cause ?? err)}`);

async function saveRepos(tx: Pick<Db, "insert" | "delete">, projectId: string, repos: string[]) {
  await tx.delete(projectRepos).where(eq(projectRepos.projectId, projectId));
  if (repos.length) await tx.insert(projectRepos).values(repos.map((repo, position) => ({ projectId, repo, position })));
}

/** Make a project. Its creator is recorded as its owner. */
export async function createProject(db: Db, raw: unknown, owner: Pick<User, "id"> | null, publishable: string[]): Promise<Project> {
  const input = checked(raw, publishable);
  try {
    return await db.transaction(async (tx) => {
      const [project] = await tx
        .insert(projects)
        .values({ name: input.name, description: input.description, context: input.context, issuesRepo: input.issuesRepo, ownerUserId: owner?.id })
        .returning();
      await saveRepos(tx, project!.id, input.repos);
      return project!;
    });
  } catch (err) {
    if (taken(err)) throw new ProjectError(`There is already a project called "${input.name}". Choose another name.`);
    throw err;
  }
}

/** Change a project. Briefs already submitted keep the repository they were submitted with. */
export async function updateProject(db: Db, id: string, raw: unknown, publishable: string[]): Promise<Project> {
  const input = checked(raw, publishable);
  if (!isId(id)) throw new ProjectError("No such project.");
  try {
    return await db.transaction(async (tx) => {
      const [project] = await tx
        .update(projects)
        .set({ name: input.name, description: input.description, context: input.context, issuesRepo: input.issuesRepo, updatedAt: new Date() })
        .where(eq(projects.id, id))
        .returning();
      if (!project) throw new ProjectError("No such project.");
      await saveRepos(tx, id, input.repos);
      return project;
    });
  } catch (err) {
    if (taken(err)) throw new ProjectError(`There is already a project called "${input.name}". Choose another name.`);
    throw err;
  }
}

async function views(db: Db, rows: Project[]): Promise<ProjectView[]> {
  if (!rows.length) return [];
  const repos = await db.select().from(projectRepos).where(inArray(projectRepos.projectId, rows.map((p) => p.id))).orderBy(asc(projectRepos.position), asc(projectRepos.repo));
  const owners = await db.select({ id: users.id, login: users.login }).from(users).where(inArray(users.id, rows.flatMap((p) => (p.ownerUserId ? [p.ownerUserId] : []))));
  return rows.map((p) => ({ ...p, repos: repos.filter((r) => r.projectId === p.id).map((r) => r.repo), owner: owners.find((o) => o.id === p.ownerUserId)?.login ?? null }));
}

/** Every project, oldest first. */
export async function listProjects(db: Db): Promise<ProjectView[]> {
  return views(db, await db.select().from(projects).orderBy(asc(projects.createdAt), asc(projects.id)));
}

export async function getProject(db: Db, id: string | null | undefined): Promise<ProjectView | null> {
  if (!id || !isId(id)) return null;
  return (await views(db, await db.select().from(projects).where(eq(projects.id, id))))[0] ?? null;
}

/** The project a person is working in: the one they last chose if it still exists, otherwise the first. Null when there is none. */
export async function currentProject(db: Db, user: Pick<User, "currentProjectId">): Promise<ProjectView | null> {
  const all = await listProjects(db);
  return all.find((p) => p.id === user.currentProjectId) ?? all[0] ?? null;
}

/** Remember the project a person chose. False when there is no such project. */
export async function chooseProject(db: Db, userId: string, projectId: string): Promise<boolean> {
  if (!(await getProject(db, projectId))) return false;
  await db.update(users).set({ currentProjectId: projectId }).where(eq(users.id, userId));
  return true;
}

/** What a project's work has cost so far, and how much work that is. */
export async function projectTotals(db: Db, projectId: string): Promise<{ briefs: number; requests: number; costUsd: number }> {
  const [counts] = await db
    .select({ briefs: sql<number>`count(*) filter (where ${requests.workflow} = 'intake')::int`, requests: sql<number>`count(*)::int` })
    .from(requests)
    .where(eq(requests.projectId, projectId));
  const [spent] = await db
    .select({ costUsd: sql<string>`coalesce(sum(${operations.costUsd}), 0)` })
    .from(operations)
    .where(sql`${operations.storyRef} in (select 'request:' || ${requests.id} from ${requests} where ${requests.projectId} = ${projectId})`);
  return { briefs: counts?.briefs ?? 0, requests: counts?.requests ?? 0, costUsd: Number(spent?.costUsd ?? 0) };
}

/**
 * An installation from before projects had one set of repositories and no project. Make its first project
 * from those, and put every request that has none in it. Does nothing once any project exists, except to
 * adopt requests left without one. Returns the project it made, if it made one.
 */
export async function ensureFirstProject(db: Db, repos: string[]): Promise<Project | null> {
  return db.transaction(async (tx) => {
    // One at a time: two processes starting together must not both make it.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('hephaestus first project'))`);
    const [first] = await tx.select().from(projects).orderBy(asc(projects.createdAt), asc(projects.id)).limit(1);
    let made: Project | null = null;
    if (!first) {
      const name = repos.length === 1 ? repos[0]!.split("/")[1]! : "First project";
      const [row] = await tx.insert(projects).values({ name, description: "", context: "", issuesRepo: repos[0] ?? null }).returning();
      made = row!;
      await saveRepos(tx, made.id, repos);
    }
    await tx.update(requests).set({ projectId: (first ?? made)!.id }).where(isNull(requests.projectId));
    return made ?? null;
  });
}
