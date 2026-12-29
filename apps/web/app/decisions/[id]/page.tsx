import Link from "next/link";
import { notFound } from "next/navigation";
import { decisionView, PrdSchema } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { AnswersForm } from "./answers-form";
import { DecisionForm } from "./decision-form";
import { label } from "../labels";
import { PrdForm } from "./prd-form";

export const dynamic = "force-dynamic";

export default async function DecisionPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const view = await decisionView(db, id);
  if (!view) notFound();
  const { ask, request, role, features, findings, prd, questions, briefId } = view;
  const brief = request.workflow === "intake";
  const can = (action: string) => ask.options.some((o) => o.key === action);
  return (
    <section className="narrow">
      <p className="muted">
        Stopped because: {label(ask.type)}
        {briefId && <> · <Link href={`/briefs/${briefId}`}>Back to the brief</Link></>}
      </p>
      <h1>{ask.question}</h1>
      {findings.length > 0 && (
        <>
          {prd && !prd.approvedAt && <p>What the auditor found in the PRD below:</p>}
          <ul>{findings.map((f) => <li key={f}>{f}</li>)}</ul>
        </>
      )}
      <h2>{brief ? "The brief" : request.requirementId ? "The requirement" : "The request"}</h2>
      <blockquote>{request.body}</blockquote>
      {ask.status !== "open" ? (
        <p className="muted">Answered: {label(ask.decision ?? "")}{ask.decidedBy ? ` by ${ask.decidedBy}` : ""}{ask.decidedAt ? ` on ${ask.decidedAt.toISOString().slice(0, 16).replace("T", " ")}` : ""}.</p>
      ) : can("answer") ? (
        <AnswersForm decisionId={ask.id} briefId={request.id} questions={questions} />
      ) : can("approve_prd") && prd ? (
        // In the order people read it: the database returns a stored PRD with its sections reordered.
        <PrdForm decisionId={ask.id} briefId={request.id} prd={PrdSchema.parse(prd.content)} />
      ) : (
        <DecisionForm
          decisionId={ask.id}
          briefId={briefId ?? undefined}
          continueLabel={ask.options.find((o) => o.key === "continue")?.label}
          canProceed={can("proceed")}
          subject={brief ? "brief" : request.requirementId ? "requirement" : "request"}
          role={role}
          request={request.body}
          // Approved stories are offered for you to keep or edit. Unapproved drafts are not: their reviewer found problems.
          features={features.map((f) => ({ feature: f.feature, story: f.draft?.approvedAt ? f.draft.body : "" }))}
        />
      )}
    </section>
  );
}
