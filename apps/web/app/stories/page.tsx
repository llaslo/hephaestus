import Link from "next/link";
import { finishedStories, storyTitle } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Badge, Empty, IssueLink, PageHeader, when } from "../ui/parts";

export const dynamic = "force-dynamic";

const short = (text: string) => (text.length > 110 ? `${text.slice(0, 110)}…` : text);

export default async function StoriesPage() {
  await requireUser();
  const stories = await finishedStories(db);
  return (
    <div className="page">
      <PageHeader
        title="Stories"
        desc="Every story that passed review, newest first. A story from a brief is published as a proposed GitHub issue once all of the brief's requirements have their stories. A story from a direct request stays here."
      />
      {stories.length === 0 ? (
        <Empty icon="stories" title="No finished stories yet." actions={<Link className="btn btn-primary" href="/briefs/new">Submit a brief</Link>}>Submit a brief to get some.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr><th scope="col">Story</th><th scope="col">Written from</th><th scope="col">GitHub issue</th><th scope="col">Approved (UTC)</th></tr>
            </thead>
            <tbody>
              {stories.map(({ story, request, source, issue }) => (
                <tr key={story.id}>
                  <td className="cell-wide"><Link className="cell-primary" href={`/stories/${story.id}`}>{storyTitle(story)}</Link></td>
                  <td>
                    {source ? (
                      <><span className="ref">{source.ref}</span> of <Link href={`/briefs/${source.briefId}`}>{source.prdTitle}</Link></>
                    ) : (
                      <span title={request.body}>Direct request: {short(request.body)}</span>
                    )}
                  </td>
                  <td>{issue ? <IssueLink issue={issue} /> : <Badge kind="outline" icon="circle">Not published</Badge>}</td>
                  <td className="cell-time">{when(story.approvedAt!)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
