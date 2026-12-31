import Link from "next/link";
import { notFound } from "next/navigation";
import { budgetStates, getProject, projectTotals } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { webEnv } from "../../../lib/env";
import { requireUser } from "../../../lib/session";
import { Breadcrumbs, Callout, PageHeader, when } from "../../ui/parts";
import { LimitsForm } from "../../ui/limits-form";
import { ProjectForm } from "../project-form";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> }) {
  await requireUser();
  const project = await getProject(db, (await params).id);
  if (!project) notFound();
  const [totals, limits] = await Promise.all([projectTotals(db, project.id), budgetStates(db, "project", project.id)]);
  const anyLimit = limits.some((l) => l.limitUsd !== null);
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
          <section className="card section" id="limits">
            <div className="card-header"><h2 className="card-title">Spending limits</h2></div>
            <div className="card-body">
              <p className="help">
                The most the agents may spend on this project's briefs. Work pauses before a limit is passed and starts again when the period ends or the limit is raised.
                Days, weeks and months are counted in UTC, and weeks start on Monday.
              </p>
              <LimitsForm subject="project" id={project.id} rows={limits} />
            </div>
            <div className="card-footer">
              {anyLimit
                ? <>When several limits apply, the lowest wins. <Link href="/limits">See every limit</Link>.</>
                : <>This project has no limit of its own. Only the installation's ceiling of ${webEnv().dailyLimitUsd.toFixed(2)} a day applies, and <Link href="/limits">your own limits</Link> if you set any.</>}
            </div>
          </section>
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
