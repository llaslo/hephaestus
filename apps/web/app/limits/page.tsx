import Link from "next/link";
import { budgetStates, listProjects } from "@hephaestus/core";
import { db } from "../../lib/db";
import { webEnv } from "../../lib/env";
import { requireUser } from "../../lib/session";
import { PageHeader } from "../ui/parts";
import { LimitsForm } from "../ui/limits-form";

export const dynamic = "force-dynamic";

const money = (n: number | null) => (n === null ? "No limit" : `$${n.toFixed(2)}`);

export default async function LimitsPage() {
  const user = await requireUser();
  const [mine, projects] = await Promise.all([budgetStates(db, "user", user.id), listProjects(db)]);
  const byProject = await Promise.all(projects.map(async (p) => ({ project: p, rows: await budgetStates(db, "project", p.id) })));
  const ceiling = webEnv().dailyLimitUsd;
  return (
    <div className="page">
      <PageHeader
        title="Spending limits"
        desc="Agents cost money each time they work. A limit pauses the work before it is passed, and the work starts again when the period ends or the limit is raised. When several limits apply, the lowest one wins."
      />
      <div className="split">
        <div className="split-main stack-lg stack">
          <section className="card" id="mine">
            <div className="card-header"><h2 className="card-title">Your own limits</h2></div>
            <div className="card-body">
              <p className="help">They cover every brief you submit, in any project. Only you can change them. Days, weeks and months are counted in UTC, and weeks start on Monday.</p>
              <LimitsForm subject="user" id={user.id} rows={mine} />
            </div>
          </section>
          <section className="card card-flush">
            <div className="card-header"><h2 className="card-title">Projects</h2></div>
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Project</th><th>Each day</th><th>Each week</th><th>Each month</th><th>Spent this month</th></tr></thead>
                <tbody>
                  {byProject.map(({ project, rows }) => (
                    <tr key={project.id}>
                      <td><Link href={`/projects/${project.id}#limits`}>{project.name}</Link></td>
                      {rows.map((r) => <td key={r.period} className={r.limitUsd === null ? "cell-empty" : "mono"}>{money(r.limitUsd)}</td>)}
                      <td className="mono">${(rows.find((r) => r.period === "month")?.spentUsd ?? 0).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="card-footer">A project's limits are changed on its page. A project has no limit until someone sets one.</div>
          </section>
        </div>
        <aside className="split-aside">
          <section className="card">
            <div className="card-header"><h2 className="card-title">The whole installation</h2></div>
            <div className="card-body">
              <dl className="dl-grid"><dt>Each day</dt><dd className="mono">${ceiling.toFixed(2)}</dd></dl>
              <p className="help">This ceiling covers all work by everyone. It is set as <span className="mono">HEPH_DAILY_BUDGET_USD</span> in <span className="mono">.env.local</span> and cannot be changed here.</p>
            </div>
          </section>
          <section className="card">
            <div className="card-header"><h2 className="card-title">One brief</h2></div>
            <div className="card-body"><p>A brief can have a limit for all its work. Set it when you submit the brief, or later on the brief's page.</p></div>
          </section>
        </aside>
      </div>
    </div>
  );
}
