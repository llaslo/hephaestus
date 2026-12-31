import Link from "next/link";
import { briefList, currentProject, listProjects } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Icon } from "../ui/icons";
import { Live } from "../ui/live";
import { Empty, PageHeader, when } from "../ui/parts";
import { RequestStatus, stateOf } from "../ui/status";
import { ProjectSwitcher } from "../ui/project-switcher";
import { PATHS } from "./paths";

export const dynamic = "force-dynamic";

const SubmitLink = () => <Link className="btn btn-primary" href="/briefs/new"><Icon name="plus" />Submit a brief</Link>;

export default async function BriefsPage() {
  const user = await requireUser();
  const projects = await listProjects(db);
  const project = await currentProject(db, user);
  const briefs = await briefList(db, 100, project?.id);
  const moving = briefs.some(({ request, waiting }) => stateOf(request.status, waiting) === "working");
  return (
    <div className="page">
      <PageHeader
        title="Briefs"
        eyebrow={<ProjectSwitcher projects={projects.map((p) => ({ id: p.id, name: p.name }))} current={project?.id ?? ""} back="/briefs" />}
        desc="A brief is a rough description of what you need. A large one becomes a PRD that you approve before any story is written; a small one becomes one epic and its stories."
        actions={<><Live interval={30_000} active={moving} renderedAt={Date.now()} /><SubmitLink /></>}
      />
      {briefs.length === 0 ? (
        <Empty icon="briefs" title={projects.length > 1 && project ? `No briefs in ${project.name} yet.` : "No briefs yet."} actions={<SubmitLink />}>A brief becomes stories, by way of a PRD that you approve when it is large.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th scope="col">Brief</th><th scope="col">Path</th><th scope="col">Status</th><th scope="col">Submitted (UTC)</th></tr>
            </thead>
            <tbody>
              {briefs.map(({ request, title, waiting }) => (
                <tr key={request.id} className={stateOf(request.status, waiting) === "waiting" ? "row-attention" : undefined}>
                  <td className="cell-wide">
                    <Link className="cell-primary" href={`/briefs/${request.id}`}>{title ?? `${request.body.slice(0, 110)}${request.body.length > 110 ? "…" : ""}`}</Link>
                    {request.repo && <span className="cell-sub">{request.repo}</span>}
                  </td>
                  <td>{request.path ? PATHS[request.path].name : <span className="cell-empty">Not chosen yet</span>}</td>
                  <td><RequestStatus status={request.status} waiting={waiting} /></td>
                  <td className="cell-time">{when(request.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
