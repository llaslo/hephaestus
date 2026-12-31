import { currentProject, listProjects } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { Breadcrumbs, PageHeader } from "../../ui/parts";
import { BriefForm } from "../brief-form";

export const dynamic = "force-dynamic";

export default async function NewBriefPage() {
  const user = await requireUser();
  const projects = await listProjects(db);
  const current = await currentProject(db, user);
  return (
    <div className="page page-narrow">
      <Breadcrumbs trail={[{ href: "/briefs", label: "Briefs" }]} current="Submit a brief" />
      <PageHeader title="Submit a brief" desc="What do you need, for whom, and why? Notes, an email or an existing PRD all work." />
      <BriefForm projects={projects.map((p) => ({ id: p.id, name: p.name, issuesRepo: p.issuesRepo }))} current={current?.id ?? ""} />
    </div>
  );
}
