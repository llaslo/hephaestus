import Link from "next/link";
import { finishedStories, storyTitle } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { IssueLink } from "./issue-link";

export const dynamic = "force-dynamic";

const short = (text: string) => (text.length > 110 ? `${text.slice(0, 110)}…` : text);

export default async function StoriesPage() {
  await requireUser();
  const stories = await finishedStories(db);
  return (
    <section>
      <h1>Stories</h1>
      <p className="muted">
        Every story that passed review, newest first. A story from a brief is published as a proposed GitHub issue once all of the brief&apos;s requirements have their stories.
        A story from a direct request stays here.
      </p>
      {stories.length === 0 ? (
        <p className="muted">No finished stories yet. Submit a <Link href="/briefs">brief</Link> to get some.</p>
      ) : (
        <table>
          <thead>
            <tr><th>Approved</th><th>Story</th><th>Written from</th><th>GitHub issue</th></tr>
          </thead>
          <tbody>
            {stories.map(({ story, request, source, issue }) => (
              <tr key={story.id}>
                <td>{story.approvedAt!.toISOString().replace("T", " ").slice(0, 16)}</td>
                <td><Link href={`/stories/${story.id}`}>{storyTitle(story)}</Link></td>
                <td>
                  {source ? (
                    <>Requirement {source.ref} of <Link href={`/briefs/${source.briefId}`}>{source.prdTitle}</Link></>
                  ) : (
                    <span title={request.body}>Direct request: {short(request.body)}</span>
                  )}
                </td>
                <td>{issue ? <IssueLink issue={issue} /> : <span className="muted">Not published</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
