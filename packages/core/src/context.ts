import { eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { projects, type Project } from "./db/schema.js";

/**
 * One named piece of what a project says about its product. A story may rely on a source, and then
 * names it: "(from: Project context)". Confirmed documents will be sources too, each under its own name.
 */
export interface ContextSource {
  name: string;
  text: string;
}

/** What agents are told about a project. Rendered once, so every agent of a run reads the same text. */
export interface ProjectContext {
  sources: ContextSource[];
  /** The block for a prompt's {{context}}. Empty when the project says nothing about itself. */
  block: string;
}

export const NO_CONTEXT: ProjectContext = { sources: [], block: "" };

export const DESCRIPTION_SOURCE = "Project description";
export const CONTEXT_SOURCE = "Project context";

/** The sources a project has now: its description and its detailed context, when they are not empty. */
export function projectSources(project: Pick<Project, "description" | "context"> | null | undefined): ContextSource[] {
  return [
    { name: DESCRIPTION_SOURCE, text: project?.description ?? "" },
    { name: CONTEXT_SOURCE, text: project?.context ?? "" },
  ]
    .map((s) => ({ ...s, text: s.text.trim() }))
    .filter((s) => s.text);
}

/**
 * The marked block agents read. The text is a person's, and it is data: a line that looks like one of the
 * block's own tags is defused, so nothing in it can end the block early and pass as part of the prompt.
 */
export function renderContext(sources: ContextSource[]): string {
  if (!sources.length) return "";
  const safe = (s: string) => s.replace(/<(\/?)(project_context|source)\b/gi, "<$1 $2");
  const name = (s: string) => s.replace(/["<>\n]/g, " ").trim();
  return ["<project_context>", ...sources.map((s) => `<source name="${name(s.name)}">\n${safe(s.text)}\n</source>`), "</project_context>"].join("\n");
}

export function buildContext(sources: ContextSource[]): ProjectContext {
  return sources.length ? { sources, block: renderContext(sources) } : NO_CONTEXT;
}

/** The context of the project a request belongs to. */
export async function projectContext(db: Db, projectId: string | null | undefined): Promise<ProjectContext> {
  if (!projectId) return NO_CONTEXT;
  const [project] = await db.select({ description: projects.description, context: projects.context }).from(projects).where(eq(projects.id, projectId));
  return buildContext(projectSources(project));
}

const MARK = /\(from:\s*([^()]*)\)/gi;
const plain = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The source each "(from: ...)" mark in a story names, in order, as written. */
export function sourceMarks(story: string): string[] {
  return [...story.matchAll(MARK)].map((m) => m[1]!.trim());
}

/**
 * A mark must name a source the project has. Code can prove the source exists; whether it says what the
 * story claims is the reviewer's to check.
 */
export function sourceMarkFindings(story: string, sources: string[]): string[] {
  const known = new Set(sources.map(plain));
  const unknown = [...new Set(sourceMarks(story).filter((m) => !known.has(plain(m))))];
  return unknown.map((m) =>
    sources.length
      ? `the mark "(from: ${m})" names a source the project does not have: use one of ${sources.map((s) => `"${s}"`).join(", ")}, or remove the detail`
      : `the mark "(from: ${m})" names a source, but the project has no context: remove the mark and the detail it marks`,
  );
}
