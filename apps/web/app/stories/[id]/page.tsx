import Link from "next/link";
import { notFound } from "next/navigation";
import { finishedStory } from "@hephaestus/core";
import { db } from "../../../lib/db";
import { requireUser } from "../../../lib/session";
import { IssueLink } from "../issue-link";
import { StoryBody } from "../story-body";

export const dynamic = "force-dynamic";

const when = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

export default async function StoryPage({ params }: { params: Promise<{ id: string }> }) {
  await requireUser();
  const found = await finishedStory(db, (await params).id);
  if (!found) notFound();
  const { story, request, source, issue, approvedBy } = found;
  return (
    <section className="narrow">
      <p className="muted"><Link href="/stories">Stories</Link></p>
      <StoryBody markdown={story.body} />

      <h2>Where it came from</h2>
      {source ? (
        <p>Requirement {source.ref} of the PRD <Link href={`/briefs/${source.briefId}`}>{source.prdTitle}</Link>:</p>
      ) : (
        <p>A request submitted directly, on {when(request.createdAt)} UTC:</p>
      )}
      <blockquote>{request.body}</blockquote>
      {story.feature !== request.body && (
        <>
          <p>The request covers more than one feature. This story is for:</p>
          <blockquote>{story.feature}</blockquote>
        </>
      )}

      <h2>Approval</h2>
      <p>
        {story.approvedByUserId
          ? `Written and approved by ${approvedBy ?? "a person"} on ${when(story.approvedAt!)} UTC.`
          : `Approved by the story reviewer on ${when(story.approvedAt!)} UTC, on draft ${story.round}. It is written for the role “${story.role}”.`}
      </p>

      <h2>GitHub issue</h2>
      {issue ? (
        <p>Published as <IssueLink issue={issue} />. Nothing is built from it until a person approves it on GitHub.</p>
      ) : source ? (
        <p className="muted">Not published yet. It is published once every requirement of its PRD has its stories.</p>
      ) : (
        <p className="muted">Not published. Only stories that come from a brief are published as issues.</p>
      )}
    </section>
  );
}
