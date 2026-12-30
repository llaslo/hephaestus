import Link from "next/link";
import { briefList } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Icon } from "../ui/icons";
import { Live } from "../ui/live";
import { Empty, PageHeader, when } from "../ui/parts";
import { RequestStatus } from "../ui/status";

export const dynamic = "force-dynamic";

const SubmitLink = () => <Link className="btn btn-primary" href="/briefs/new"><Icon name="plus" />Submit a brief</Link>;

export default async function BriefsPage() {
  await requireUser();
  const briefs = await briefList(db);
  const moving = briefs.some(({ request }) => request.status === "open" || request.status === "prd_approved");
  return (
    <div className="page">
      <PageHeader
        title="Briefs"
        desc="A brief is a rough description of what you need. It becomes a PRD that you approve before any story is written."
        actions={<><Live interval={30_000} active={moving} renderedAt={Date.now()} /><SubmitLink /></>}
      />
      {briefs.length === 0 ? (
        <Empty icon="briefs" title="No briefs yet." actions={<SubmitLink />}>A brief becomes a PRD that you approve before any story is written.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th scope="col">Brief</th><th scope="col">Status</th><th scope="col">Submitted (UTC)</th></tr>
            </thead>
            <tbody>
              {briefs.map(({ request, title }) => (
                <tr key={request.id} className={request.status === "needs_human" ? "row-attention" : undefined}>
                  <td className="cell-wide">
                    <Link className="cell-primary" href={`/briefs/${request.id}`}>{title ?? `${request.body.slice(0, 110)}${request.body.length > 110 ? "…" : ""}`}</Link>
                    {request.repo && <span className="cell-sub">{request.repo}</span>}
                  </td>
                  <td><RequestStatus status={request.status} /></td>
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
