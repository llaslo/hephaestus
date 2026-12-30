import { webEnv } from "../../../lib/env";
import { requireUser } from "../../../lib/session";
import { Breadcrumbs, PageHeader } from "../../ui/parts";
import { BriefForm } from "../brief-form";

export const dynamic = "force-dynamic";

export default async function NewBriefPage() {
  await requireUser();
  return (
    <div className="page page-narrow">
      <Breadcrumbs trail={[{ href: "/briefs", label: "Briefs" }]} current="Submit a brief" />
      <PageHeader title="Submit a brief" desc="What do you need, for whom, and why? Notes, an email or an existing PRD all work." />
      <BriefForm repos={webEnv().repos} />
    </div>
  );
}
