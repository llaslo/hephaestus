import { recentOperations, spentTodayUsd } from "@hephaestus/core";
import { db } from "../../lib/db";
import { requireUser } from "../../lib/session";
import { Live } from "../ui/live";
import { Empty, PageHeader, when } from "../ui/parts";
import { OperationStatus } from "../ui/status";

export const dynamic = "force-dynamic";

const usd = (n: number) => `$${n.toFixed(n < 1 ? 4 : 2)}`;
const int = (n: number) => n.toLocaleString("en-US");
/** A request by the start of its id; an issue by its repository and number, without the owner. The full reference is in the tooltip. */
const shortRef = (ref: string) => ref.replace(/^(request:.{8}).*/, "$1").replace(/^github:[^/]+\//, "");

export default async function LedgerPage() {
  await requireUser();
  const [ops, today] = await Promise.all([recentOperations(db, 200), spentTodayUsd(db)]);
  const total = ops.reduce((s, o) => s + Number(o.costUsd), 0);
  const running = ops.filter((o) => o.status === "running").length;
  const finished = ops.filter((o) => o.status !== "running");
  const succeeded = finished.filter((o) => o.status === "succeeded").length;

  return (
    <div className="page page-wide">
      <PageHeader
        title="Ledger"
        desc="Every agent call, newest first, with its tokens and cost."
        actions={<Live interval={15_000} active={running > 0} renderedAt={Date.now()} />}
      />
      <section className="tiles" aria-label="Totals">
        <div className="tile"><div className="tile-label">Spend today (UTC)</div><div className="tile-value">{usd(today)}</div></div>
        <div className="tile"><div className="tile-label">Spend, last {ops.length} ops</div><div className="tile-value">{usd(total)}</div></div>
        <div className="tile">
          <div className="tile-label">Operations</div><div className="tile-value">{int(ops.length)}</div>
          <div className="tile-note">{running} running</div>
        </div>
        <div className="tile">
          <div className="tile-label">Pass rate</div><div className="tile-value">{finished.length ? `${Math.round((succeeded / finished.length) * 100)}%` : "—"}</div>
          <div className="tile-note">{succeeded} of {finished.length} finished</div>
        </div>
      </section>

      {ops.length === 0 ? (
        <Empty icon="ledger" title="No operations yet.">
          Submit a brief, or label an issue <code>factory:approved</code> in a watched repo, and start the worker.
        </Empty>
      ) : (
        <section className="section">
          <div className="table-wrap is-sticky">
            <table className="table table-dense table-pin-first">
              <thead>
                <tr>
                  <th className="th-group is-empty" colSpan={5} />
                  <th className="th-group col-start" colSpan={3} scope="colgroup">Tokens</th>
                  <th className="th-group col-start is-empty" colSpan={2} />
                </tr>
                <tr>
                  <th scope="col">Started (UTC)</th>
                  <th scope="col">Story or request</th>
                  <th scope="col">Persona and step</th>
                  <th scope="col">Model</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="num col-start">In</th>
                  <th scope="col" className="num">Out</th>
                  <th scope="col" className="num">Cached</th>
                  <th scope="col" className="num col-start">Duration</th>
                  <th scope="col" className="num">Cost</th>
                </tr>
              </thead>
              <tbody>
                {ops.map((o) => (
                  <tr key={o.id} title={o.description}>
                    <td className="cell-time">{when(o.startedAt, true)}</td>
                    <td>{o.storyRef ? <span className="ref" title={o.storyRef}>{shortRef(o.storyRef)}</span> : <span className="cell-empty">—</span>}</td>
                    <td>{o.persona}<span className="cell-sub">{o.step ? `${o.step} · ` : ""}{o.category}</span></td>
                    <td>{o.model}<span className="cell-sub">{o.runtime}</span></td>
                    <td><OperationStatus status={o.status} /><span className="cell-sub">attempt {o.attempt}</span></td>
                    <td className="num col-start">{int(o.inputTokens)}</td>
                    <td className="num">{int(o.outputTokens)}</td>
                    <td className="num">{int(o.cacheReadTokens)}</td>
                    <td className="num col-start">{o.durationMs == null ? "—" : `${(o.durationMs / 1000).toFixed(1)}s`}</td>
                    <td className="num">
                      {o.costSource === "unknown" ? "unknown" : usd(Number(o.costUsd))}
                      <span className="cell-sub">{o.costSource ?? "—"}</span>
                      {o.computedCostUsd && o.costSource === "provider" && <span className="cell-sub">calc {usd(Number(o.computedCostUsd))}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="table-caption">Showing the last {ops.length} operations.</div>
          </div>
        </section>
      )}
    </div>
  );
}
