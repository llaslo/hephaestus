import Link from "next/link";
import { decisionInbox } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { label } from "./labels";

export const dynamic = "force-dynamic";

export default async function DecisionsPage({ searchParams }: { searchParams: Promise<{ answered?: string }> }) {
  await requireUser();
  const rows = await decisionInbox(db);
  const open = rows.filter((r) => r.ask.status === "open");
  const done = rows.filter((r) => r.ask.status !== "open");
  const { answered } = await searchParams;
  const list = (items: typeof rows) => (
    <table>
      <thead>
        <tr><th>Raised</th><th>Why</th><th>Request or brief</th><th>Answer</th></tr>
      </thead>
      <tbody>
        {items.map(({ ask, request }) => (
          <tr key={ask.id}>
            <td>{ask.createdAt.toISOString().replace("T", " ").slice(0, 16)}</td>
            <td>{label(ask.type)}</td>
            <td><Link href={`/decisions/${ask.id}`}>{request.body.slice(0, 110)}{request.body.length > 110 ? "…" : ""}</Link></td>
            <td className="muted">{ask.status === "open" ? "—" : `${label(ask.decision ?? ask.status)}${ask.decidedBy ? ` by ${ask.decidedBy}` : ""}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
  return (
    <>
      <h1>Decisions</h1>
      {answered && <p className="ok">Answer saved. The worker picks it up within a minute.</p>}
      {open.length ? list(open) : <p className="muted">Nothing is waiting for you.</p>}
      {done.length > 0 && (<><h2>Answered</h2>{list(done)}</>)}
    </>
  );
}
