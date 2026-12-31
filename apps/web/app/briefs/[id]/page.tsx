import Link from "next/link";
import { notFound } from "next/navigation";
import { briefHolds, briefView, budgetStates, getProject, storyTitle, type Request } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { Held } from "../../ui/held";
import { Icon } from "../../ui/icons";
import { LimitsForm } from "../../ui/limits-form";
import { Live, LiveRow, LiveSection } from "../../ui/live";
import { Badge, Breadcrumbs, Callout, Empty, IssueLink, PageHeader, when } from "../../ui/parts";
import { RequestStatus } from "../../ui/status";
import { guide } from "../../decisions/guide";
import { PATHS } from "../paths";
import { PrdView } from "../prd-view";
import { STATUS } from "../status";
import { Stepper } from "./stepper";
import { briefSteps } from "./steps";

export const dynamic = "force-dynamic";

const FINISHED: ReadonlySet<Request["status"]> = new Set(["stories_ready", "rejected", "published"]);

type View = NonNullable<Awaited<ReturnType<typeof briefView>>>;
type Row = View["requirements"][number];
type Item = View["epics"][number]["items"][number];

/** Where one requirement stands, or the one request of a brief without a PRD. */
function Progress({ row, prdChanged }: { row: Item; prdChanged?: boolean }) {
  if (row.askId) return <Link className="badge badge-attention" href={`/decisions/${row.askId}`}><Icon name="person" />Waiting on you</Link>;
  switch (row.request?.status) {
    case undefined: return <Badge kind="outline" icon="circle">Not started</Badge>;
    case "open": return <Badge kind="info" icon="spinner" spin>Agents are writing</Badge>;
    case "needs_human": return <Badge kind="info" icon="clock">{prdChanged ? "Reworded: starts when you approve the PRD" : "Your answer is being applied"}</Badge>;
    case "stories_ready": return <Badge kind="success" icon="check">Stories written</Badge>;
    case "rejected": return <Badge kind="danger" icon="x-circle">Rejected</Badge>;
    default: return <Badge kind="neutral" icon="circle">{STATUS[row.request!.status]}</Badge>;
  }
}

/** One requirement with where it stands and the stories written from it. */
function RequirementRow({ row, prdChanged }: { row: Row; prdChanged: boolean }) {
  return (
    <LiveRow className={row.askId ? "row-attention" : undefined} signature={`${row.request?.status}${row.askId}${row.stories.map((s) => s.issue?.number).join()}`}>
      <td><span className="ref" title={row.requirement.text}>{row.requirement.ref}</span></td>
      <td><Progress row={row} prdChanged={prdChanged} /></td>
      <td className="cell-wide"><StoryLinks stories={row.stories} /></td>
    </LiveRow>
  );
}

function StoryLinks({ stories }: { stories: Item["stories"] }) {
  if (stories.length === 0) return <span className="cell-empty">—</span>;
  return (
    <div className="cell-stack">
      {stories.map((s) => (
        <div key={s.id}>
          <Link href={`/stories/${s.id}`}>{storyTitle(s)}</Link>
          {s.issue && <> <IssueLink issue={s.issue} short /></>}
        </div>
      ))}
    </div>
  );
}

function PrdState({ prd }: { prd: NonNullable<View["prd"]> }) {
  if (prd.approvedAt) return <Badge kind="success" icon="check-circle">Approved</Badge>;
  if (prd.changedByUserId) return <Badge kind="attention" icon="person">Changed, waiting for your approval</Badge>;
  if (!prd.audit) return <Badge kind="info" icon="spinner" spin>Draft, being checked</Badge>;
  if (prd.audit.verdict === "approve") return <Badge kind="neutral" icon="check">Draft, checked: no problems found</Badge>;
  return <Badge kind="attention" icon="alert">Draft, the check found {prd.audit.findings.length} problem(s)</Badge>;
}

export default async function BriefPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ removed?: string; answered?: string }> }) {
  await requireUser();
  const view = await briefView(db, (await params).id);
  if (!view) notFound();
  const { request, prd, inForce, approver, ask, answers, costUsd, approvalPending, requirements, epics } = view;
  const prdChanged = ask?.type === "prd_change";
  const { removed, answered } = await searchParams;
  const [project, holds, limit] = await Promise.all([getProject(db, view.request.projectId), briefHolds(db, view.request.id), budgetStates(db, "brief", view.request.id)]);
  const { status } = request;
  const working = status === "open";
  const writing = status === "writing";
  // A brief on the epic path has no PRD: it is one epic, whose stories are written from the brief itself.
  const epicPath = request.path === "epic";
  const epic = epicPath ? epics[0] : undefined;
  const own = epic?.items[0];
  const items: Item[] = epicPath ? (own ? [own] : []) : requirements;
  const waitingOn = items.filter((r) => r.askId).length;
  const firstAsk = items.find((r) => r.askId)?.askId;
  // Every request made from the brief has finished: the worker publishes at its next check, within a minute.
  const publishingNext = status === "writing" && items.length > 0 && items.every((r) => r.request && FINISHED.has(r.request.status));
  const written = requirements.filter((r) => r.request?.status === "stories_ready").length;
  // Anything a worker will move along without a person. An answered question waits for the worker too.
  const live = working || writing || (status === "needs_human" && !ask);
  // A spending limit is holding the brief, or a request made from it, before its next step.
  const paused = holds.length > 0;
  const words =
    paused ? "Paused by a spending limit"
    : publishingNext ? "Stories written, your confirmation next"
    : status === "needs_human" && !ask ? "Your answer is being applied"
    : working && approvalPending ? "Recording your approval"
    : working && !request.path ? "Suggesting a path"
    : working && epicPath ? (epic ? "Publishing the stories" : "Naming the epic")
    : working && prd?.approvedAt ? (epics.length ? "Publishing the stories" : "Planning the epics")
    : STATUS[status];
  const title = epicPath ? (epic?.epic.title ?? "Epic not named yet") : request.path ? (prd?.content.title ?? "PRD not written yet") : "Path not chosen yet";
  const steps = briefSteps({
    path: request.path,
    status,
    submitted: when(request.createdAt),
    prd: prd ? { version: prd.version, approved: prd.approvedAt !== null || inForce, audited: prd.audit !== null } : null,
    approver: approver?.login ?? null,
    ask: ask?.type ?? null,
    approvalPending,
    epics: epics.length,
    requirements: items.map((r) => ({ status: r.request?.status ?? null, waiting: r.askId !== null })),
    stories: items.reduce((n, r) => n + r.stories.length, 0),
  });

  return (
    <div className="page">
      <Breadcrumbs trail={[{ href: "/briefs", label: "Briefs" }]} current={title} />
      <PageHeader
        title={title}
        meta={<><RequestStatus status={status} waiting={(ask ? 1 : 0) + waitingOn} words={ask || waitingOn ? undefined : words} /><span>Submitted {when(request.createdAt)} UTC</span>{request.repo && <span className="mono">{request.repo}</span>}</>}
        actions={<Live interval={10_000} active={live} renderedAt={Date.now()} status={words} />}
      />

      <LiveSection signature={steps.map((s) => s.state + s.note).join()}>
        <Stepper steps={steps} />
      </LiveSection>

      <div className="section stack">
        {Number(removed) > 0 && <Callout kind="success">Removed {Number(removed)} password(s), key(s) or email address(es) before saving.</Callout>}
        {answered && working && <Callout kind="success">Answer saved. Work continues within a minute.</Callout>}
        <LiveSection signature={`${words}${ask?.id ?? ""}${waitingOn}${holds.map((h) => `${h.subject}${h.period}${h.limitUsd}`).join()}`}>
          {holds.map((hold) => <Held key={`${hold.subject}${hold.period}`} hold={hold} />)}
          {status === "needs_human" && ask ? (
            <Callout
              kind="warning" icon="person" title={`Waiting on you: ${ask.question}`}
              actions={<Link className="btn btn-primary" href={`/decisions/${ask.id}`}>{guide(ask.type).action}<Icon name="arrow" /></Link>}
            >
              {prdChanged ? "The other requirements carry on in the meantime. The reworded one is written again once you approve." : "Nothing more happens on this brief until you answer."}
            </Callout>
          ) : status === "needs_human" ? (
            <Callout kind="info" icon="spinner" spin title="Your answer is saved.">Work continues within a minute.</Callout>
          ) : working && paused ? null : working ? (
            <Callout kind="info" icon="spinner" spin title={`${words}.`} />
          ) : writing && own?.askId ? (
            <Callout
              kind="warning" icon="person" title="Waiting on you: the stories need your answer before they can be finished."
              actions={<Link className="btn btn-primary" href={`/decisions/${own.askId}`}>Answer the question<Icon name="arrow" /></Link>}
            />
          ) : writing && waitingOn > 0 && firstAsk ? (
            <Callout
              kind="warning" icon="person"
              title={`Waiting on you: ${waitingOn === 1 ? "1 requirement needs" : `${waitingOn} requirements need`} your answer.`}
              actions={<><Link className="btn btn-primary" href={`/decisions/${firstAsk}`}>{waitingOn === 1 ? "Answer the question" : "Answer the first question"}<Icon name="arrow" /></Link><a className="btn btn-sm" href="#stories">See them all</a></>}
            >
              The other requirements carry on in the meantime. Nothing is published until every one is finished.
            </Callout>
          ) : publishingNext ? (
            <Callout kind="info" icon="spinner" spin title="All the stories are written.">Within a minute you are shown what will be published and asked to confirm it.</Callout>
          ) : writing ? (
            <Callout kind="info" icon="spinner" spin title="Stories are being written." />
          ) : status === "published" ? (
            <Callout kind="success" title="Published as proposed issues.">{epicPath ? "The epic is an issue" : "Each epic is an issue"}, with its stories as sub-issues. Nothing is built from a story until a person approves it on GitHub, and nothing is ever built from an epic.</Callout>
          ) : status === "rejected" ? (
            <Callout kind="error" icon="x-circle" live={false} title="Rejected." />
          ) : (
            <Callout kind="success" title={`${STATUS[status]}.`} />
          )}
        </LiveSection>
      </div>

      <div className="split section">
        <div className="split-main">
          <LiveSection signature={!request.path ? "unchosen" : epicPath ? `epic${epic?.epic.id ?? ""}${epic?.issue?.number ?? ""}` : prd ? `${prd.version}${prd.approvedAt?.getTime() ?? ""}${prd.audit?.verdict ?? ""}` : "none"}>
            {epic ? (
              <section className="card" id="epic">
                <div className="card-header">
                  <h2 className="card-title">Epic</h2>
                  {epic.issue ? <IssueLink issue={epic.issue} /> : status !== "rejected" && <Badge kind="neutral" icon="circle">Not published yet</Badge>}
                </div>
                <div className="card-body stack">
                  <h3 className="card-title">{epic.epic.title}</h3>
                  <p>{epic.epic.summary}</p>
                </div>
                <div className="card-footer">This brief is small enough to be one epic, so it has no PRD. Its stories are written from the brief itself.</div>
              </section>
            ) : epicPath ? (
              <Empty compact title="Epic not named yet">It appears here when the planner has named it. This brief is one epic, so it has no PRD.</Empty>
            ) : !request.path ? (
              <Empty compact title="Path not chosen yet">Once it is chosen, the PRD appears here, or the epic if the brief needs no PRD.</Empty>
            ) : prd ? (
              <section className="card" id="prd">
                <div className="card-header">
                  <h2 className="card-title">PRD, version {prd.version}</h2>
                  <PrdState prd={prd} />
                </div>
                <div className="card-body"><PrdView prd={prd.content} /></div>
                {prd.approvedAt && <div className="card-footer">Approved by {approver?.login ?? "a person"} on {when(prd.approvedAt)} UTC.</div>}
              </section>
            ) : (
              <Empty compact title="PRD not written yet">It appears here once it is written.</Empty>
            )}
          </LiveSection>

          {own?.request && (
            <section className="section" id="stories">
              <div className="section-header">
                <h2 className="section-title">Stories<span className="count">{own.stories.length} written</span></h2>
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th scope="col">Progress</th><th scope="col">Stories</th></tr>
                  </thead>
                  <tbody>
                    <LiveRow className={own.askId ? "row-attention" : undefined} signature={`${own.request.status}${own.askId}${own.stories.map((s) => s.issue?.number).join()}`}>
                      <td><Progress row={own} /></td>
                      <td className="cell-wide"><StoryLinks stories={own.stories} /></td>
                    </LiveRow>
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {requirements.length > 0 && (
            <section className="section" id="stories">
              <div className="section-header">
                <h2 className="section-title">Stories<span className="count">{epics.length > 0 && `${epics.length === 1 ? "1 epic" : `${epics.length} epics`} · `}{written} of {requirements.length} requirements</span></h2>
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th scope="col">Requirement</th><th scope="col">Progress</th><th scope="col">Stories</th></tr>
                  </thead>
                  {epics.length === 0 ? <tbody>{requirements.map((row) => <RequirementRow key={row.requirement.id} row={row} prdChanged={prdChanged} />)}</tbody> : epics.map(({ epic, issue, items }, i) => (
                    <tbody key={epic.id}>
                      <LiveRow className="row-group" signature={`${issue?.number}`}>
                        <th colSpan={3} scope="rowgroup">
                          <div className="row-group-head">
                            <span className="row-group-kicker">Epic {i + 1}</span>
                            <span>{epic.title}</span>
                            {issue && <IssueLink issue={issue} short />}
                          </div>
                          <span className="cell-sub">{epic.summary}</span>
                        </th>
                      </LiveRow>
                      {items.map((row) => row.requirement && <RequirementRow key={row.requirement.id} row={{ ...row, requirement: row.requirement }} prdChanged={prdChanged} />)}
                    </tbody>
                  ))}
                </table>
              </div>
            </section>
          )}
        </div>

        <aside className="split-aside">
          <section className="card">
            <div className="card-header"><h2 className="card-title">Details</h2></div>
            <div className="card-body">
              <dl className="dl-grid">
                <dt>Submitted</dt><dd>{when(request.createdAt)} UTC</dd>
                {project && <><dt>Project</dt><dd><Link href={`/projects/${project.id}`}>{project.name}</Link></dd></>}
                {request.repo && <><dt>Repository</dt><dd className="mono">{request.repo}</dd></>}
                <dt>Path</dt><dd className={request.path ? undefined : "is-empty"}>{request.path ? PATHS[request.path].name : "Not chosen yet"}</dd>
                {prd && <><dt>PRD</dt><dd>Version {prd.version}</dd></>}
                {prd?.approvedAt && <><dt>Approved by</dt><dd>{approver?.login ?? "a person"}</dd></>}
                <dt>Agent cost so far</dt><dd className="mono">${costUsd.toFixed(4)}</dd>
              </dl>
            </div>
            <div className="card-footer">Cost includes the stories.</div>
          </section>
          <section className="card" id="limit">
            <div className="card-header"><h2 className="card-title">Spending limit</h2></div>
            <div className="card-body">
              <p className="help">The most the agents may spend on this brief. Empty means no limit of its own.</p>
              <LimitsForm subject="brief" id={request.id} rows={limit} />
            </div>
          </section>
          <section className="card">
            <div className="card-header"><h2 className="card-title">The brief</h2></div>
            <div className="card-body"><blockquote className="quote is-clamped" tabIndex={0}>{request.body}</blockquote></div>
          </section>
          {answers.length > 0 && (
            <section className="card">
              <div className="card-header"><h2 className="card-title">Questions you were asked</h2></div>
              <div className="card-body">
                <dl className="dl">
                  {answers.map((a) => (
                    <div key={a.question}><dt>{a.question}</dt><dd className={a.answer ? undefined : "is-empty"}>{a.answer || "No answer given."}</dd></div>
                  ))}
                </dl>
              </div>
            </section>
          )}
        </aside>
      </div>
    </div>
  );
}
