import Link from "next/link";
import { notFound } from "next/navigation";
import { decisionView, PrdSchema, type PublishPlan } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { Icon } from "../../ui/icons";
import { Breadcrumbs, Callout, PageHeader, when } from "../../ui/parts";
import { DecisionState } from "../../ui/status";
import { AnswersForm, Reject } from "./answers-form";
import { DecisionForm } from "./decision-form";
import { guide } from "../guide";
import { label } from "../labels";
import { PrdForm } from "./prd-form";
import { PathForm } from "./path-form";
import { PublishForm } from "./publish-form";
import { RewordForm } from "./reword-form";
import { isPath } from "../../briefs/paths";

export const dynamic = "force-dynamic";

export default async function DecisionPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const { id } = await params;
  const view = await decisionView(db, id);
  if (!view) notFound();
  const { ask, request, role, features, findings, prd, questions, briefId, explanation, requirement, change } = view;
  const brief = request.workflow === "intake";
  const subject = brief ? "brief" : request.requirementId ? "requirement" : "request";
  const can = (action: string) => ask.options.some((o) => o.key === action);
  const g = guide(ask.type);
  const suggestion = ask.context as { suggested?: string; reason?: string };
  const plan = ask.type === "publish" ? (ask.context as { plan?: PublishPlan }).plan : undefined;
  const foundTitle = prd && !prd.approvedAt ? "What the check found in the PRD" : "What was found";
  // The person's text is shown marked in the main column when the question explains itself in their own words.
  const explained = ask.status === "open" && explanation !== null && (can("reword") || can("answer"));
  const form = (
    <DecisionForm
      decisionId={ask.id}
      briefId={briefId ?? undefined}
      continueLabel={ask.options.find((o) => o.key === "continue")?.label}
      canProceed={can("proceed")}
      subject={subject}
      role={role}
      request={request.body}
      // Approved stories are offered for you to keep or edit. Unapproved drafts are not: their reviewer found problems.
      features={features.map((f) => ({ feature: f.feature, story: f.draft?.approvedAt ? f.draft.body : "" }))}
      noReject={can("reword") && explanation !== null}
    />
  );
  return (
    <div className="page">
      <Breadcrumbs trail={[{ href: "/decisions", label: "Waiting on you" }]} current={g.label} />
      <PageHeader
        eyebrow={<><DecisionState ask={ask} /><span>{g.label}</span></>}
        title={ask.question}
        actions={briefId && <Link className="btn" href={`/briefs/${briefId}`}>Back to the brief</Link>}
      />
      <div className="split">
        <div className="split-main">
          {ask.status === "open" && (
            <section className="guide" aria-label="What happened and what you can do">
              <div><h2 className="guide-title">What happened</h2><p>{g.happened}</p></div>
              <div><h2 className="guide-title">What you can do</h2><p>{g.todo}</p></div>
            </section>
          )}
          {ask.status !== "open" ? (
            <Callout kind={ask.status === "withdrawn" ? undefined : "success"} icon={ask.status === "withdrawn" ? "ban" : undefined}>
              Answered: {plan && ask.decision === "continue" ? "publishing confirmed" : label(ask.decision ?? ask.status)}{ask.decidedBy ? ` by ${ask.decidedBy}` : ""}{ask.decidedAt ? ` on ${when(ask.decidedAt)} UTC` : ""}.
            </Callout>
          ) : can("choose_path") ? (
            <PathForm decisionId={ask.id} briefId={request.id} suggested={isPath(suggestion.suggested) ? suggestion.suggested : null} reason={suggestion.reason ?? ""} />
          ) : can("answer") ? (
            <AnswersForm decisionId={ask.id} briefId={request.id} questions={questions} explained={explanation} />
          ) : can("approve_prd") && prd ? (
            // In the order people read it: the database returns a stored PRD with its sections reordered.
            <PrdForm decisionId={ask.id} briefId={request.id} prd={PrdSchema.parse(prd.content)} change={change} />
          ) : plan && can("continue") ? (
            <PublishForm decisionId={ask.id} briefId={request.id} plan={plan} />
          ) : can("reword") && explanation ? (
            <RewordForm decisionId={ask.id} briefId={briefId ?? undefined} subject={subject} explained={explanation} requirementRef={requirement?.ref}>
              {form}
            </RewordForm>
          ) : (
            form
          )}
        </div>
        <aside className="split-aside is-sticky">
          {findings.length > 0 && !explained && (
            <section className="card">
              <div className="card-header"><h2 className="card-title">{foundTitle}<span className="count">{findings.length}</span></h2></div>
              <div className="card-body"><ul className="findings">{findings.map((f) => <li key={f}><Icon name="alert" /><span>{f}</span></li>)}</ul></div>
            </section>
          )}
          {!explained && (
            <section className="card">
              <div className="card-header"><h2 className="card-title">The {subject}</h2></div>
              <div className="card-body"><blockquote className="quote is-clamped" tabIndex={0}>{request.body}</blockquote></div>
            </section>
          )}
          {explained && (
            <section className="card">
              <div className="card-header"><h2 className="card-title">How this works</h2></div>
              <div className="card-body stack">
                <p>The marked words are yours. The explanations and examples were written by an agent to help you.</p>
                <p>Nothing from an example is used unless you choose it, and you can change it first.</p>
                {requirement && <p>This text is requirement <span className="ref">{requirement.ref}</span> of the PRD.</p>}
              </div>
            </section>
          )}
          {explained && findings.length > 0 && (
            <details className="card details-card">
              <summary className="card-header"><span className="card-title">Details from the checks<span className="count">{findings.length}</span></span></summary>
              <div className="card-body"><ul className="findings">{findings.map((f) => <li key={f}><Icon name="alert" /><span>{f}</span></li>)}</ul></div>
            </details>
          )}
        </aside>
      </div>
    </div>
  );
}
