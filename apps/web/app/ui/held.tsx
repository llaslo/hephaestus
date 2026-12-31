import Link from "next/link";
import { holdWords, type BudgetHold } from "@hephaestus/core";
import { Callout } from "./parts";

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text.replace(/\.$/, ""));

/** Work a spending limit is holding back: which limit, what is used, when it starts again, and where to change it. */
export function Held({ hold, briefs }: { hold: BudgetHold; briefs?: { id: string; workflow: string; body: string }[] }) {
  const words = holdWords(hold);
  const listed = (briefs ?? []).filter((b) => b.workflow === "intake");
  return (
    <Callout
      kind="warning" icon="clock" live={false} title="Paused by a spending limit"
      actions={words.change.href ? <Link className="btn btn-sm" href={words.change.href}>{words.change.label}</Link> : undefined}
    >
      {words.limit}. {words.used}, so the work has paused before spending it. Nothing is lost. {words.resumes}
      {!words.change.href && <> {words.change.label}</>}
      {listed.length > 0 && <> {listed.length === 1 ? "The brief it holds:" : "The briefs it holds:"} {listed.map((b, i) => <span key={b.id}>{i > 0 && "; "}<Link href={`/briefs/${b.id}`}>{clip(b.body, 60)}</Link></span>)}</>}
    </Callout>
  );
}
