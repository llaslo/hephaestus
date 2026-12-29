import Link from "next/link";
import { briefList } from "@hephaestus/core";
import { db } from "../../lib/db";
import { webEnv } from "../../lib/env";
import { requireUser } from "../../lib/session";
import { BriefForm } from "./brief-form";
import { STATUS } from "./status";

export const dynamic = "force-dynamic";

export default async function BriefsPage() {
  await requireUser();
  const briefs = await briefList(db);
  return (
    <section className="narrow">
      <h1>Briefs</h1>
      <p className="muted">A brief is a rough description of what you need. It becomes a PRD that you approve before any story is written.</p>
      <h2>Submit a brief</h2>
      <BriefForm repos={webEnv().repos} />
      <h2>Submitted</h2>
      {briefs.length === 0 ? (
        <p className="muted">No briefs yet.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Submitted</th><th>Brief</th><th>Status</th></tr>
          </thead>
          <tbody>
            {briefs.map(({ request, title }) => (
              <tr key={request.id}>
                <td>{request.createdAt.toISOString().replace("T", " ").slice(0, 16)}</td>
                <td><Link href={`/briefs/${request.id}`}>{title ?? `${request.body.slice(0, 110)}${request.body.length > 110 ? "…" : ""}`}</Link></td>
                <td className={request.status === "needs_human" ? "s-blocked" : "muted"}>{STATUS[request.status]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
