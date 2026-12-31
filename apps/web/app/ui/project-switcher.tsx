"use client";
import { chooseProjectAction } from "../actions";

/**
 * Which project a list shows. With one project there is nothing to choose, and nothing is shown.
 * Choosing another one is remembered for the person, so every list and the next brief follow it.
 */
export function ProjectSwitcher({ projects, current, back }: { projects: { id: string; name: string }[]; current: string; back: "/briefs" | "/stories" }) {
  if (projects.length < 2) return null;
  return (
    <form action={chooseProjectAction} className="project-switcher">
      <input type="hidden" name="back" value={back} />
      <label className="project-switcher-label" htmlFor="project-switcher">Project</label>
      <select className="select select-auto select-sm" id="project-switcher" name="project" defaultValue={current} onChange={(e) => e.currentTarget.form?.requestSubmit()}>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      <noscript><button className="btn btn-sm">Show</button></noscript>
    </form>
  );
}
