"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { submitBriefAction, type SubmitBriefState } from "../actions";
import { Callout } from "../ui/parts";
import { PATHS } from "./paths";

const CHOICES = [
  { value: "", name: "Suggest one for me", desc: "An agent reads the brief and suggests a path. You confirm it, or choose the other, before anything is written." },
  { value: "prd", name: PATHS.prd.name, desc: `${PATHS.prd.next} ${PATHS.prd.fits}` },
  { value: "epic", name: PATHS.epic.name, desc: `${PATHS.epic.next} ${PATHS.epic.fits}` },
];

const MAX = 20_000;

export interface BriefProject {
  id: string;
  name: string;
  /** Where its issues go. Null until someone chooses one on the project's page. */
  issuesRepo: string | null;
}

export function BriefForm({ projects, current }: { projects: BriefProject[]; current: string }) {
  const [state, action, pending] = useActionState<SubmitBriefState, FormData>(submitBriefAction, {});
  const [length, setLength] = useState(0);
  const [projectId, setProjectId] = useState(current);
  const [limit, setLimit] = useState("");
  const project = projects.find((p) => p.id === projectId) ?? projects[0];
  if (!project) return <Callout kind="warning" actions={<Link className="btn btn-primary" href="/projects/new">Create a project</Link>}>A brief belongs to a project, and there is none yet.</Callout>;
  return (
    <form action={action} className="form" data-guard>
      {state.error && <Callout kind="error" pre>{state.error}</Callout>}
      <div className="field">
        <label className="label" htmlFor="brief">The brief</label>
        <p className="help" id="brief-help">Passwords, keys and email addresses are removed before the brief is saved.</p>
        <textarea
          className="textarea" id="brief" name="brief" rows={12} required maxLength={MAX} aria-describedby="brief-help"
          defaultValue={state.text ?? ""} onChange={(e) => setLength(e.target.value.length)}
        />
        <div className="field-foot"><span /><span>{(length || (state.text ?? "").length).toLocaleString("en-US")} / {MAX.toLocaleString("en-US")}</span></div>
      </div>
      <div className="field">
        <label className="label" htmlFor="project">Project</label>
        <p className="help" id="project-help">
          {project.issuesRepo
            ? <>Its stories will be proposed as issues in <span className="mono">{project.issuesRepo}</span>.</>
            : <>This project has no repository for its issues yet. <Link href={`/projects/${project.id}`}>Choose one on its page</Link> before submitting.</>}
        </p>
        {projects.length === 1 ? (
          <><input type="hidden" name="project" value={project.id} /><p className="field-static">{project.name}</p></>
        ) : (
          <select className="select select-auto" id="project" name="project" required value={project.id} onChange={(e) => setProjectId(e.target.value)} aria-describedby="project-help">
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
      </div>
      <div className="field">
        <label className="label" htmlFor="limit">Spending limit <span className="optional">optional</span></label>
        <p className="help" id="limit-help">The most the agents may spend on this brief, in dollars. Work pauses before passing it, and you can raise it later. Leave empty for no limit of its own.</p>
        <span className="money money-narrow"><input className="input" id="limit" name="limit" inputMode="decimal" autoComplete="off" placeholder="No limit" value={limit} onChange={(e) => setLimit(e.target.value)} aria-describedby="limit-help" /></span>
      </div>
      <div className="field">
        <span className="label" id="path-label">Path</span>
        <p className="help" id="path-help">How much is prepared before stories are written.</p>
        <div className="option-grid" role="radiogroup" aria-labelledby="path-label" aria-describedby="path-help">
          {CHOICES.map((c) => (
            <label key={c.value} className="option-card">
              <input type="radio" name="path" value={c.value} defaultChecked={c.value === ""} />
              <span className="option-card-title">{c.name}</span>
              <span className="option-card-desc">{c.desc}</span>
            </label>
          ))}
        </div>
      </div>
      <Callout kind="info" title="What happens next">
        On either path the stories are proposed as issues labelled for review, grouped under an epic.
        Nothing is built from an issue until a person approves it.
      </Callout>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={pending || !project.issuesRepo} aria-busy={pending}>Submit the brief</button>
        <Link className="btn btn-ghost" href="/briefs">Cancel</Link>
      </div>
    </form>
  );
}
