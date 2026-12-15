import { notFound } from "next/navigation";
import { decisionView, OPERATIONAL_STOPS } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { DecisionForm } from "./decision-form";

export const dynamic = "force-dynamic";

export default async function DecisionPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const view = await decisionView(db, id);
  if (!view) notFound();
  const { ask, request, role, features, findings } = view;
  return (
    <section className="narrow">
      <p className="muted">Stopped because: {ask.type.replaceAll("_", " ")}</p>
      <h1>{ask.question}</h1>
      {findings.length > 0 && (<ul>{findings.map((f) => <li key={f}>{f}</li>)}</ul>)}
      <h2>The request</h2>
      <blockquote>{request.body}</blockquote>
      {ask.status === "open" ? (
        <DecisionForm
          decisionId={ask.id}
          canContinue={OPERATIONAL_STOPS.has(ask.type)}
          role={role}
          // Approved stories are offered for you to keep or edit. Unapproved drafts are not: their reviewer found problems.
          features={features.map((f) => ({ feature: f.feature, story: f.draft?.approvedAt ? f.draft.body : "" }))}
        />
      ) : (
        <p className="muted">Answered: {ask.decision}{ask.decidedBy ? ` by ${ask.decidedBy}` : ""}{ask.decidedAt ? ` on ${ask.decidedAt.toISOString().slice(0, 16).replace("T", " ")}` : ""}.</p>
      )}
    </section>
  );
}
