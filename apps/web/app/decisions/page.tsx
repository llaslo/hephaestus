import Link from "next/link";
import { decisionInbox } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Live, LiveSection } from "../ui/live";
import { Callout, Empty, PageHeader, when } from "../ui/parts";
import { DecisionState } from "../ui/status";
import { label } from "./labels";

export const dynamic = "force-dynamic";

export default async function DecisionsPage({ searchParams }: { searchParams: Promise<{ answered?: string }> }) {
  await requireUser();
  const rows = await decisionInbox(db);
  const open = rows.filter((r) => r.ask.status === "open");
  const done = rows.filter((r) => r.ask.status !== "open");
  const { answered } = await searchParams;
  const list = (items: typeof rows) => (
    <LiveSection signature={items.map((r) => r.ask.id + r.ask.status).join()}>
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr><th scope="col">Request or brief</th><th scope="col">Answer</th><th scope="col">Raised (UTC)</th></tr>
          </thead>
          <tbody>
            {items.map(({ ask, request }) => (
              <tr key={ask.id} className={ask.status === "open" ? "row-attention" : undefined}>
                <td className="cell-wide">
                  <Link className="cell-primary" href={`/decisions/${ask.id}`}>{request.body.slice(0, 110)}{request.body.length > 110 ? "…" : ""}</Link>
                  <span className="cell-sub">Stopped because: {label(ask.type)}</span>
                </td>
                <td><DecisionState ask={ask} /></td>
                <td className="cell-time">{when(ask.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </LiveSection>
  );
  return (
    <div className="page">
      <PageHeader
        title="Decisions"
        desc="Questions the factory has stopped on. It continues when a person answers."
        actions={<Live interval={30_000} renderedAt={Date.now()} />}
      />
      {answered && <Callout kind="success" live>Answer saved. The worker picks it up within a minute.</Callout>}
      <section className="section">
        <div className="section-header"><h2 className="section-title">Waiting for you<span className="count">{open.length}</span></h2></div>
        {open.length ? list(open) : <Empty compact icon="check-circle" title="Nothing is waiting for you." />}
      </section>
      {done.length > 0 && (
        <section className="section">
          <div className="section-header"><h2 className="section-title">Answered<span className="count">{done.length}</span></h2></div>
          {list(done)}
        </section>
      )}
    </div>
  );
}
