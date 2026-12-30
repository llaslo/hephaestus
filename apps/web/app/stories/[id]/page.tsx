import Link from "next/link";
import { notFound } from "next/navigation";
import { finishedStory, storyTitle } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { Badge, Breadcrumbs, IssueLink, when } from "../../ui/parts";
import { StoryBody } from "../story-body";

export const dynamic = "force-dynamic";

export default async function StoryPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const found = await finishedStory(db, (await params).id);
  if (!found) notFound();
  const { story, request, source, epic, issue, approvedBy } = found;
  // A story from a brief, on either path, belongs to an epic once the epics are planned.
  const fromBrief = source !== null || epic !== null;
  const published = issue
    ? <Badge kind="success" icon="issue">Published</Badge>
    : fromBrief ? <Badge kind="neutral" icon="clock">Not published yet</Badge> : <Badge kind="outline" icon="circle">Not published</Badge>;
  return (
    <div className="page">
      <Breadcrumbs trail={[{ href: "/stories", label: "Stories" }]} current={storyTitle(story)} />
      <div className="page-meta">{published}<span>Approved {when(story.approvedAt!)} UTC</span></div>
      <div className="split section">
        <div className="split-main"><StoryBody markdown={story.body} /></div>
        <aside className="split-aside">
          <section className="card">
            <div className="card-header"><h2 className="card-title">GitHub issue</h2></div>
            <div className="card-body stack-sm">
              {issue ? (
                <><p><IssueLink issue={issue} /></p><p className="help">Nothing is built from it until a person approves it on GitHub.</p></>
              ) : (
                <p className="help">{source ? "It is published once every requirement of its PRD has its stories." : epic ? "It is published under its epic once all of the brief's stories are written." : "Only stories that come from a brief are published as issues."}</p>
              )}
            </div>
          </section>
          <section className="card">
            <div className="card-header"><h2 className="card-title">Where it came from</h2></div>
            <div className="card-body stack-sm">
              {epic && <p>The epic <Link href={`/briefs/${epic.briefId}#stories`}>{epic.title}</Link></p>}
              {source ? (
                <p><span className="ref">{source.ref}</span> of the PRD <Link href={`/briefs/${source.briefId}`}>{source.prdTitle}</Link></p>
              ) : epic ? (
                <p>A <Link href={`/briefs/${epic.briefId}`}>brief</Link> with no PRD, submitted on {when(request.createdAt)} UTC</p>
              ) : (
                <p>A request submitted directly, on {when(request.createdAt)} UTC</p>
              )}
              <blockquote className="quote is-clamped" tabIndex={0}>{request.body}</blockquote>
              {story.feature !== request.body && (
                <>
                  <p>The request covers more than one feature. This story is for:</p>
                  <blockquote className="quote">{story.feature}</blockquote>
                </>
              )}
            </div>
          </section>
          <section className="card">
            <div className="card-header"><h2 className="card-title">Approval</h2></div>
            <div className="card-body">
              <dl className="dl-grid">
                <dt>Approved by</dt><dd>{story.approvedByUserId ? (approvedBy ?? "a person") : "The story reviewer"}</dd>
                <dt>On</dt><dd>{when(story.approvedAt!)} UTC</dd>
                {!story.approvedByUserId && <><dt>Draft</dt><dd>{story.round}</dd><dt>Role</dt><dd>{story.role}</dd></>}
              </dl>
            </div>
          </section>
        </aside>
      </div>
    </div>
  );
}
