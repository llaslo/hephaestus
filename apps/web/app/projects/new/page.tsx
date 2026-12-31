import { webEnv } from "../../../lib/env";
import { requireUser } from "../../../lib/session";
import { Breadcrumbs, PageHeader } from "../../ui/parts";
import { ProjectForm } from "../project-form";

export const dynamic = "force-dynamic";

export default async function NewProjectPage() {
  await requireUser();
  const { repos } = webEnv();
  return (
    <div className="page page-narrow">
      <Breadcrumbs trail={[{ href: "/projects", label: "Projects" }]} current="New project" />
      <PageHeader title="New project" desc="A project is one product. Its briefs, stories and spending are kept apart from every other project's." />
      <ProjectForm project={{ name: "", description: "", context: "", repos: [], issuesRepo: repos.length === 1 ? repos[0]! : null }} publishable={repos} />
    </div>
  );
}
