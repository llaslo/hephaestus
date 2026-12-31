"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { saveProjectAction, type SaveProjectState } from "../actions";
import { Callout } from "../ui/parts";

const MAX_CONTEXT = 20_000;

export interface ProjectFields {
  id?: string;
  name: string;
  description: string;
  context: string;
  repos: string[];
  issuesRepo: string | null;
}

/**
 * A project's details. `publishable` lists the repositories this installation can publish issues to;
 * the project's own repositories are typed in, because they only describe the product.
 */
export function ProjectForm({ project, publishable }: { project: ProjectFields; publishable: string[] }) {
  const [state, action, pending] = useActionState<SaveProjectState, FormData>(saveProjectAction, {});
  // Held here, so a refused save leaves every field as the person typed it.
  const [f, setF] = useState({ name: project.name, description: project.description, context: project.context, repos: project.repos.join("\n"), issuesRepo: project.issuesRepo ?? "" });
  const set = (key: keyof typeof f) => (e: { target: { value: string } }) => setF((was) => ({ ...was, [key]: e.target.value }));
  return (
    <form action={action} className="form" data-guard>
      {state.error && <Callout kind="error" pre>{state.error}</Callout>}
      {project.id && <input type="hidden" name="id" value={project.id} />}
      <div className="field">
        <label className="label" htmlFor="name">Name</label>
        <input className="input" id="name" name="name" required maxLength={80} value={f.name} onChange={set("name")} />
      </div>
      <div className="field">
        <label className="label" htmlFor="description">Description <span className="optional">optional</span></label>
        <p className="help" id="description-help">One or two sentences: what the product is and who uses it. The agents read this as background.</p>
        <textarea className="textarea" id="description" name="description" rows={2} maxLength={500} value={f.description} onChange={set("description")} aria-describedby="description-help" />
      </div>
      <div className="field">
        <label className="label" htmlFor="context">Detailed context <span className="optional">optional</span></label>
        <p className="help" id="context-help">
          Background a newcomer would need: how the product works, its users, its terms, its limits. The agents read it to understand a
          brief, and never build from it. When a story takes a detail from it, the story says so, for example &ldquo;(from: Project context)&rdquo;.
          Leave out passwords, keys and email addresses.
        </p>
        <textarea className="textarea" id="context" name="context" rows={12} maxLength={MAX_CONTEXT} value={f.context} onChange={set("context")} aria-describedby="context-help" />
        <div className="field-foot"><span /><span>{f.context.length.toLocaleString("en-US")} / {MAX_CONTEXT.toLocaleString("en-US")}</span></div>
      </div>
      <div className="field">
        <label className="label" htmlFor="repos">Repositories <span className="optional">optional</span></label>
        <p className="help" id="repos-help">The GitHub repositories the product lives in, one per line, as owner/name. They describe the product. Stories are not sent to them.</p>
        <textarea className="textarea textarea-mono" id="repos" name="repos" rows={3} value={f.repos} onChange={set("repos")} aria-describedby="repos-help" placeholder="acme/shop" />
      </div>
      <div className="field">
        <label className="label" htmlFor="issuesRepo">Where issues go</label>
        <p className="help" id="issues-help">
          Epics and stories are published here as GitHub issues, after you confirm each time.
          {publishable.length === 0 && " No repository is set up yet: set HEPH_REPOS in .env.local and restart."}
        </p>
        <select className="select select-auto" id="issuesRepo" name="issuesRepo" value={f.issuesRepo} onChange={set("issuesRepo")} aria-describedby="issues-help">
          <option value="">Not chosen yet</option>
          {publishable.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={pending} aria-busy={pending}>{project.id ? "Save the project" : "Create the project"}</button>
        <Link className="btn btn-ghost" href="/projects">Cancel</Link>
      </div>
    </form>
  );
}
