import Link from "next/link";
import { currentProject, listProjects, projectTotals } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Icon } from "../ui/icons";
import { Badge, Empty, PageHeader } from "../ui/parts";

export const dynamic = "force-dynamic";

const NewLink = () => <Link className="btn btn-primary" href="/projects/new"><Icon name="plus" />New project</Link>;

export default async function ProjectsPage() {
  const user = await requireUser();
  const projects = await listProjects(db);
  const current = await currentProject(db, user);
  const totals = await Promise.all(projects.map((p) => projectTotals(db, p.id)));
  return (
    <div className="page">
      <PageHeader title="Projects" desc="A project is one product: its description, its background, its repositories and where its issues go. Briefs and stories are listed one project at a time." actions={<NewLink />} />
      {projects.length === 0 ? (
        <Empty icon="projects" title="No projects yet." actions={<NewLink />}>A brief belongs to a project, so make one first.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th scope="col">Project</th><th scope="col">Issues go to</th><th scope="col">Briefs</th><th scope="col">Agent cost</th></tr>
            </thead>
            <tbody>
              {projects.map((p, i) => (
                <tr key={p.id}>
                  <td className="cell-wide">
                    <Link className="cell-primary" href={`/projects/${p.id}`}>{p.name}</Link>
                    {projects.length > 1 && p.id === current?.id && <> <Badge kind="neutral" icon="check">You are working in this one</Badge></>}
                    {p.description && <span className="cell-sub">{p.description}</span>}
                  </td>
                  <td>{p.issuesRepo ? <span className="mono">{p.issuesRepo}</span> : <span className="cell-empty">Not chosen yet</span>}</td>
                  <td>{totals[i]!.briefs}</td>
                  <td className="mono">${totals[i]!.costUsd.toFixed(4)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
