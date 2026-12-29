import Link from "next/link";
import { notFound } from "next/navigation";
import { briefView } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { PrdView } from "../prd-view";
import { STATUS } from "../status";

export const dynamic = "force-dynamic";

const when = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

/** What the button to the waiting question says. */
const ACTIONS: Record<string, string> = {
  clarify: "Answer the analyst's questions",
  prd_approval: "Review and approve the PRD",
  prd_draft_cap: "Fix and approve the PRD",
};

export default async function BriefPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ removed?: string; answered?: string }> }) {
  await requireUser();
  const view = await briefView(db, (await params).id);
  if (!view) notFound();
  const { request, prd, approver, ask, answers, costUsd, approvalPending } = view;
  const { removed, answered } = await searchParams;
  const working = request.status === "open";
  return (
    <section className="narrow">
      {working && <meta httpEquiv="refresh" content="10" />}
      <p className="muted">Brief, submitted {when(request.createdAt)} UTC{request.repo ? `, for ${request.repo}` : ""}</p>
      <h1>{prd?.content.title ?? "PRD not written yet"}</h1>
      {Number(removed) > 0 && <p className="ok">Removed {Number(removed)} password(s), key(s) or email address(es) before saving.</p>}
      {answered && working && <p className="ok">Answer saved. The worker picks it up within a minute.</p>}
      <p>
        <strong>
          {working && approvalPending
            ? "Recording your approval"
            : prd?.approvedAt
              ? `PRD approved by ${approver?.login ?? "a person"} on ${when(prd.approvedAt)} UTC`
              : STATUS[request.status]}
          .
        </strong>{" "}
        {working && "This page reloads every 10 seconds."}
        {request.status === "prd_approved" && "Writing stories from an approved PRD is still to come."}
        {request.status === "needs_human" && !ask && "The question has been answered and is waiting for the worker."}
      </p>
      {ask && (
        <p>
          <Link className="button primary" href={`/decisions/${ask.id}`}>{ACTIONS[ask.type] ?? "Answer the question"}</Link>{" "}
          <span className="muted">{ask.question}</span>
        </p>
      )}

      <h2>The brief</h2>
      <blockquote>{request.body}</blockquote>

      {answers.length > 0 && (
        <>
          <h2>Questions the analyst asked</h2>
          <dl>
            {answers.map((a) => (
              <div key={a.question}>
                <dt>{a.question}</dt>
                <dd>{a.answer || <span className="muted">No answer given.</span>}</dd>
              </div>
            ))}
          </dl>
        </>
      )}

      {prd && (
        <>
          <h2>
            PRD, version {prd.version}{" "}
            <span className="muted">
              {prd.approvedAt ? "(approved)" : prd.audit ? `(draft; the auditor ${prd.audit.verdict === "approve" ? "found no problems" : `found ${prd.audit.findings.length} problem(s)`})` : "(draft, being audited)"}
            </span>
          </h2>
          <PrdView prd={prd.content} />
        </>
      )}
      <p className="muted">Agent cost so far: ${costUsd.toFixed(4)}</p>
    </section>
  );
}
