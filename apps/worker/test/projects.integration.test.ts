/** Projects: making and changing them, the first one made from the installation's settings, and briefs kept apart. Against a real PostgreSQL. */
import { describe, expect, it } from "vitest";
import {
  allowList, briefList, chooseProject, createDb, createProject, currentProject, ensureFirstProject, eq, finishedStories, getProject, listProjects, projectTotals,
  schema, signIn, sql, startStories, submitRequest, updateProject,
} from "@hephaestus/core";

const url = process.env.DATABASE_URL;
const FP = "f".repeat(32);
const WATCHED = ["acme/shop", "acme/site"];

describe.skipIf(!url)("projects (integration)", async () => {
  const db = createDb(url!);
  const tag = Math.random().toString(36).slice(2, 8);
  let githubId = Math.floor(Math.random() * 1e9);
  const person = async () => (await signIn(db, { id: githubId, login: "alice" }, allowList(`${githubId}:alice`))).user;
  const fields = (name: string, more: Record<string, unknown> = {}) => ({ name: `${name} ${tag}`, description: "", context: "", repos: [], issuesRepo: null, ...more });

  it("a project is made by its owner and can be changed; its repositories are kept in the order given", async () => {
    const user = await person();
    const made = await createProject(db, fields("Shop", { description: " The web shop. ", context: "Orders ship from one warehouse.", repos: ["acme/shop", "acme/api", "acme/shop"], issuesRepo: "acme/shop" }), user, WATCHED);
    expect(await getProject(db, made.id)).toMatchObject({ name: `Shop ${tag}`, description: "The web shop.", repos: ["acme/shop", "acme/api"], issuesRepo: "acme/shop", owner: "alice" });
    await updateProject(db, made.id, fields("Shop", { repos: ["acme/api"], issuesRepo: "" }), WATCHED);
    expect(await getProject(db, made.id)).toMatchObject({ description: "", repos: ["acme/api"], issuesRepo: null, owner: "alice" });
    expect(await getProject(db, "not-an-id")).toBeNull();
  });

  it("refuses a project that cannot be used, in words for the person", async () => {
    const user = await person();
    const make = (more: Record<string, unknown>) => createProject(db, fields("Bad", more), user, WATCHED);
    await expect(make({ name: " " })).rejects.toThrow("Give the project a name.");
    await expect(make({ repos: ["not a repo"] })).rejects.toThrow("owner/name");
    await expect(make({ issuesRepo: "someone/else" })).rejects.toThrow("not set up for that repository");
    await expect(make({ context: "Log in with password: hunter2secret" })).rejects.toThrow("Remove the passwords");
    await createProject(db, fields("Twice"), user, WATCHED);
    await expect(createProject(db, { ...fields("Twice"), name: `TWICE ${tag}` }, user, WATCHED)).rejects.toThrow("already a project called");
    await expect(updateProject(db, "00000000-0000-4000-8000-000000000000", fields("Gone"), WATCHED)).rejects.toThrow("No such project.");
  });

  it("briefs, their requests and their stories are kept apart by project, and so is what they cost", async () => {
    const user = await person();
    const [a, b] = [await createProject(db, fields("A", { issuesRepo: "acme/shop" }), user, WATCHED), await createProject(db, fields("B"), user, WATCHED)];
    const brief = async (projectId: string, text: string) => (await submitRequest(db, { text, source: "test", workflow: "intake", path: "epic", repo: "acme/shop", projectId }, FP)).request;
    const [inA, inB] = [await brief(a.id, "Brief for A."), await brief(b.id, "Brief for B.")];
    expect((await briefList(db, 100, a.id)).map((r) => r.request.id)).toEqual([inA.id]);
    expect((await briefList(db, 100, b.id)).map((r) => r.request.id)).toEqual([inB.id]);
    expect((await briefList(db, 1000)).map((r) => r.request.id)).toEqual(expect.arrayContaining([inA.id, inB.id]));

    // A request made from a brief belongs to the brief's project, and its story is listed there only.
    const [run] = await db.insert(schema.workflowRuns).values({ requestId: inA.id, workflow: "intake", stage: "epics", status: "succeeded" }).returning();
    await db.insert(schema.epics).values({ requestId: inA.id, position: 0, title: "Epic", summary: "S" });
    await db.transaction((tx) => startStories(tx, inA));
    const [child] = await db.select().from(schema.requests).where(eq(schema.requests.parentRequestId, inA.id));
    expect(child!.projectId).toBe(a.id);
    const [childRun] = await db.insert(schema.workflowRuns).values({ requestId: child!.id, workflow: "refine", stage: "stories_ready", status: "succeeded" }).returning();
    await db.update(schema.requests).set({ status: "stories_ready" }).where(eq(schema.requests.id, child!.id));
    await db.insert(schema.storyDrafts).values({ requestId: child!.id, workflowRunId: childRun!.id, featureIndex: 0, round: 1, role: "customer", feature: "F", body: "# Story for A", approvedAt: new Date() });
    expect((await finishedStories(db, 200, a.id)).map((s) => s.story.body)).toEqual(["# Story for A"]);
    expect(await finishedStories(db, 200, b.id)).toEqual([]);
    expect(run).toBeDefined();
    expect(await projectTotals(db, a.id)).toMatchObject({ briefs: 1, requests: 2 });
    expect(await projectTotals(db, b.id)).toMatchObject({ briefs: 1, requests: 1, costUsd: 0 });
  });

  it("remembers the project a person chose, and falls back to the first when there is no choice", async () => {
    const user = await person();
    const made = await createProject(db, fields("Chosen"), user, WATCHED);
    const first = (await listProjects(db))[0]!;
    expect((await currentProject(db, { currentProjectId: null }))!.id).toBe(first.id);
    expect(await chooseProject(db, user.id, "00000000-0000-4000-8000-000000000000")).toBe(false);
    expect(await chooseProject(db, user.id, made.id)).toBe(true);
    const [again] = await db.select().from(schema.users).where(eq(schema.users.id, user.id));
    expect((await currentProject(db, again!))!.id).toBe(made.id);
  });

  it("a request submitted without a project goes to the first one", async () => {
    const first = (await listProjects(db))[0]!;
    const { request } = await submitRequest(db, { text: "Customers want to cancel orders.", source: "test" }, FP);
    expect(request.projectId).toBe(first.id);
  });

  it("the first project is made once from the installation's repositories, and adopts requests that have none", async () => {
    // Its own database rows only: other tests in this database already have projects, so this one runs in a transaction that is rolled back.
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`update requests set project_id = null`);
        await tx.execute(sql`update users set current_project_id = null`);
        await tx.execute(sql`delete from project_repos`);
        await tx.execute(sql`delete from projects`);
        const [orphan] = await tx.insert(schema.requests).values({ body: "From before projects.", source: "test" }).returning();
        const made = await ensureFirstProject(tx as never, ["acme/shop"]);
        expect(made).toMatchObject({ name: "shop", issuesRepo: "acme/shop", ownerUserId: null });
        expect((await tx.select().from(schema.projectRepos)).map((r) => r.repo)).toEqual(["acme/shop"]);
        expect((await tx.select().from(schema.requests).where(eq(schema.requests.id, orphan!.id)))[0]!.projectId).toBe(made!.id);
        // Again: nothing new, and a later request without a project is adopted.
        const [later] = await tx.insert(schema.requests).values({ body: "Later.", source: "test" }).returning();
        expect(await ensureFirstProject(tx as never, ["acme/other", "acme/more"])).toBeNull();
        expect(await tx.select().from(schema.projects)).toHaveLength(1);
        expect((await tx.select().from(schema.requests).where(eq(schema.requests.id, later!.id)))[0]!.projectId).toBe(made!.id);
        throw new Error("roll back");
      }),
    ).rejects.toThrow("roll back");
  });
});
