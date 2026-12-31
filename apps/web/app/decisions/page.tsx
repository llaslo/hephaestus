import Link from "next/link";
import { briefList, currentHolds, decisionInbox } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Held } from "../ui/held";
import { Icon } from "../ui/icons";
import { Live, LiveSection } from "../ui/live";
import { Callout, Empty, PageHeader, when } from "../ui/parts";
import { DecisionState, stateOf } from "../ui/status";
import { ago, guide } from "./guide";

export const dynamic = "force-dynamic";

type Row = Awaited<ReturnType<typeof decisionInbox>>[number];

const waited = (asked: Date, now: number) => (now - asked.getTime() < 60_000 ? "Asked just now" : `Waiting ${ago(asked, now)}`);
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);
const briefName = (brief: NonNullable<Row["brief"]>) => brief.title ?? clip(brief.body, 80);

/** Where a question belongs: the brief it is about, and the requirement when it is about one of several. */
function Belongs({ row }: { row: Row }) {
  const { request, brief } = row;
  if (!brief) return <>A request: “{clip(request.body, 140)}”</>;
  const link = <Link href={`/briefs/${brief.id}`}>{briefName(brief)}</Link>;
  // A request made from one requirement of a PRD: say which. A brief's own request repeats the brief, so it is not shown.
  return request.requirementId ? <>In the brief {link}, about: “{clip(request.body, 140)}”</> : <>In the brief {link}</>;
}

export default async function WaitingPage({ searchParams }: { searchParams: Promise<{ answered?: string }> }) {
  await requireUser();
  const [rows, briefs, holds] = await Promise.all([decisionInbox(db), briefList(db), currentHolds(db)]);
  // Oldest first: the one that has waited longest is at the top.
  const open = rows.filter((r) => r.ask.status === "open").reverse();
  const done = rows.filter((r) => r.ask.status !== "open");
  const working = briefs.filter((b) => stateOf(b.request.status, b.waiting) === "working").length;
  const { answered } = await searchParams;
  const now = Date.now();
  return (
    <div className="page">
      <PageHeader
        title="Waiting on you"
        desc="Work that has stopped until a person answers. Everything else carries on by itself."
        actions={<Live interval={30_000} renderedAt={now} />}
      />
      {answered && <Callout kind="success" live>Answer saved. Work continues within a minute.</Callout>}
      {holds.length > 0 && (
        <LiveSection signature={holds.map((h) => `${h.hold.subject}${h.hold.period}${h.hold.subjectId}${h.briefs.length}`).join()}>
          <div className="section stack">{holds.map((h) => <Held key={`${h.hold.subject}${h.hold.period}${h.hold.subjectId}`} hold={h.hold} briefs={h.briefs} />)}</div>
        </LiveSection>
      )}
      <section className="section">
        <LiveSection signature={open.map((r) => r.ask.id).join()}>
          {open.length === 0 ? (
            <Empty
              icon="check-circle" title="Nothing is waiting on you."
              actions={<><Link className="btn btn-primary" href="/briefs/new"><Icon name="plus" />Submit a brief</Link>{briefs.length > 0 && <Link className="btn" href="/briefs">See all briefs</Link>}</>}
            >
              {holds.length > 0
                ? "Work paused by a spending limit is shown above. It starts again when the limit is raised or its period ends."
                : working > 0
                ? `${working === 1 ? "1 brief is" : `${working} briefs are`} being worked on. If one needs you, it appears here.`
                : "When work stops for a question only a person can answer, it appears here."}
            </Empty>
          ) : (
            <ol className="inbox" aria-label={`${open.length} waiting on you`}>
              {open.map((row) => {
                const g = guide(row.ask.type);
                return (
                  <li className="inbox-item" key={row.ask.id}>
                    <div className="inbox-text">
                      <p className="inbox-kicker"><Icon name="person" />{g.label}<span className="inbox-age">{waited(row.ask.createdAt, now)}</span></p>
                      <Link className="inbox-title" href={`/decisions/${row.ask.id}`}>{row.ask.question}</Link>
                      <p className="inbox-context"><Belongs row={row} /></p>
                    </div>
                    <Link className="btn btn-primary" href={`/decisions/${row.ask.id}`}>{g.action}<Icon name="arrow" /></Link>
                  </li>
                );
              })}
            </ol>
          )}
        </LiveSection>
      </section>
      {done.length > 0 && (
        <section className="section">
          <div className="section-header"><h2 className="section-title">Already answered<span className="count">{done.length}</span></h2></div>
          <LiveSection signature={done.map((r) => r.ask.id + r.ask.status).join()}>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">Asked (UTC)</th></tr>
                </thead>
                <tbody>
                  {done.map((row) => (
                    <tr key={row.ask.id}>
                      <td className="cell-wide">
                        <Link className="cell-primary" href={`/decisions/${row.ask.id}`}>{guide(row.ask.type).label}</Link>
                        <span className="cell-sub"><Belongs row={row} /></span>
                      </td>
                      <td><DecisionState ask={row.ask} /></td>
                      <td className="cell-time">{when(row.ask.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </LiveSection>
        </section>
      )}
    </div>
  );
}
