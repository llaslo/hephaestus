import Link from "next/link";
import { notFound } from "next/navigation";
import { briefView } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { PrdView } from "../prd-view";
import { STATUS } from "../status";

export const dynamic = "force-dynamic";

const when = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");
const storyTitle = (body: string) => /^#\s+(.+)$/m.exec(body)?.[1] ?? "Untitled story";

/** Where one requirement's request stands. */
const REQUIREMENT_STATUS: Record<string, string> = {
  open: "Agents are writing",
  needs_human: "An answer is being applied",
  stories_ready: "Stories written",
  rejected: "Rejected by a person",
};

/** What the button to the waiting question says. */
const ACTIONS: Record<string, string> = {
  clarify: "Answer the analyst's questions",
  untraced: "Decide whether to publish",
  no_stories: "See why nothing can be published",
  prd_approval: "Review and approve the PRD",
  prd_draft_cap: "Fix and approve the PRD",
};

export default async function BriefPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ removed?: string; answered?: string }> }) {
  await requireUser();
  const view = await briefView(db, (await params).id);
  if (!view) notFound();
  const { request, prd, approver, ask, answers, costUsd, approvalPending, requirements } = view;
  const { removed, answered } = await searchParams;
  const working = request.status === "open";
  const writing = request.status === "prd_approved";
  const waitingOn = requirements.filter((r) => r.askId).length;
  return (
    <section className="narrow">
      {(working || writing) && <meta httpEquiv="refresh" content="10" />}
      <p className="muted">Brief, submitted {when(request.createdAt)} UTC{request.repo ? `, for ${request.repo}` : ""}</p>
      <h1>{prd?.content.title ?? "PRD not written yet"}</h1>
      {Number(removed) > 0 && <p className="ok">Removed {Number(removed)} password(s), key(s) or email address(es) before saving.</p>}
      {answered && working && <p className="ok">Answer saved. The worker picks it up within a minute.</p>}
      <p>
        <strong>{working && approvalPending ? "Recording your approval" : working && prd?.approvedAt ? "Publishing the stories" : STATUS[request.status]}.</strong>{" "}
        {writing && waitingOn > 0 && `${waitingOn === 1 ? "1 requirement is" : `${waitingOn} requirements are`} waiting for a person, below. `}
        {(working || writing) && "This page reloads every 10 seconds."}
        {request.status === "published" && "Each issue carries the proposed label. Nothing is built from one until a person approves it on GitHub."}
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
          {prd.approvedAt && <p className="muted">Approved by {approver?.login ?? "a person"} on {when(prd.approvedAt)} UTC.</p>}
          <PrdView prd={prd.content} />
        </>
      )}

      {requirements.length > 0 && (
        <>
          <h2>Stories</h2>
          <table>
            <thead>
              <tr><th>Requirement</th><th>Progress</th><th>Stories</th></tr>
            </thead>
            <tbody>
              {requirements.map(({ requirement, request: child, stories, askId }) => (
                <tr key={requirement.id}>
                  <td><strong>{requirement.ref}</strong></td>
                  <td className={askId ? "s-blocked" : "muted"}>
                    {askId ? <Link href={`/decisions/${askId}`}>Needs your answer</Link> : child ? REQUIREMENT_STATUS[child.status] : "Not started"}
                  </td>
                  <td>
                    {stories.length === 0 && <span className="muted">—</span>}
                    {stories.map((s) => (
                      <div key={s.id}>
                        {s.issue ? <a href={`https://github.com/${s.issue.repo}/issues/${s.issue.number}`}>#{s.issue.number} {s.issue.title}</a> : storyTitle(s.body)}
                      </div>
                    ))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      <p className="muted">Agent cost so far, stories included: ${costUsd.toFixed(4)}</p>
    </section>
  );
}
