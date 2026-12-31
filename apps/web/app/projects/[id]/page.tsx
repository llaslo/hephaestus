import Link from "next/link";
import { notFound } from "next/navigation";
import { getProject, projectTotals } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { webEnv } from "../../../lib/env";
import { requireUser } from "../../../lib/session";
import { Breadcrumbs, Callout, PageHeader, when } from "../../ui/parts";
import { ProjectForm } from "../project-form";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requireUser();
  const project = await getProject(db, (await params).id);
  if (!project) notFound();
  const totals = await projectTotals(db, project.id);
  const { saved } = await searchParams;
  return (
    <div className="page">
      <Breadcrumbs trail={[{ href: "/projects", label: "Projects" }]} current={project.name} />
      <PageHeader title={project.name} desc={project.description || undefined} />
      <div className="split">
        <div className="split-main">
          <div className="notices">
            {saved && <Callout kind="success">Saved.</Callout>}
            {!project.issuesRepo && (
              <Callout kind="warning" live={false} title="No repository for issues yet.">A brief cannot be submitted to this project until you choose where its issues go, below.</Callout>
            )}
          </div>
          <ProjectForm project={{ id: project.id, name: project.name, description: project.description, context: project.context, repos: project.repos, issuesRepo: project.issuesRepo }} publishable={webEnv().repos} />
        </div>
        <aside className="split-aside">
          <section className="card">
            <div className="card-header"><h2 className="card-title">So far</h2></div>
            <div className="card-body">
              <dl className="dl-grid">
                <dt>Briefs</dt><dd>{totals.briefs}</dd>
                <dt>Agent cost</dt><dd className="mono">${totals.costUsd.toFixed(4)}</dd>
                <dt>Owner</dt><dd className={project.owner ? undefined : "is-empty"}>{project.owner ?? "Nobody: made from this installation's settings"}</dd>
                <dt>Created</dt><dd>{when(project.createdAt)} UTC</dd>
              </dl>
            </div>
            <div className="card-footer">This project has no budget of its own. Only the installation's daily limit applies.</div>
          </section>
          <section className="card">
            <div className="card-header"><h2 className="card-title">Who can see it</h2></div>
            <div className="card-body"><p>Everyone who can sign in sees every project, and can edit it.</p></div>
          </section>
          <Link className="btn" href="/briefs/new">Submit a brief</Link>
        </aside>
      </div>
    </div>
  );
}
