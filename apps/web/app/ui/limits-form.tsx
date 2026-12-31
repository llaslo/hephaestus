"use client";
import { useActionState, useState } from "react";
import { saveLimitsAction, type SaveLimitsState } from "../actions";
import { Callout } from "./parts";

export interface LimitRow {
  period: "day" | "week" | "month" | "total";
  limitUsd: number | null;
  spentUsd: number;
}

const LABEL: Record<LimitRow["period"], string> = { day: "Each day", week: "Each week", month: "Each month", total: "For all its work" };
const SPENT: Record<LimitRow["period"], string> = { day: "today", week: "this week", month: "this month", total: "so far" };

/**
 * The spending limits of a project, a person or a brief. An empty box means no limit. What was typed is
 * held here, so a refused save leaves it in place.
 */
export function LimitsForm({ subject, id, rows }: { subject: "project" | "user" | "brief"; id: string; rows: LimitRow[] }) {
  const [state, action, pending] = useActionState<SaveLimitsState, FormData>(saveLimitsAction, {});
  const [typed, setTyped] = useState(() => Object.fromEntries(rows.map((r) => [r.period, r.limitUsd === null ? "" : r.limitUsd.toFixed(2)])));
  return (
    <form action={action} className="limits" data-guard>
      {state.error && <Callout kind="error" pre>{state.error}</Callout>}
      {state.saved && <Callout kind="success" live>Saved. Work held by a limit you raised starts again within a minute.</Callout>}
      <input type="hidden" name="subject" value={subject} />
      <input type="hidden" name="id" value={id} />
      {rows.map((r) => {
        const over = r.limitUsd !== null && r.spentUsd >= r.limitUsd;
        return (
          <div className="limits-row" key={r.period}>
            <label className="label" htmlFor={`limit-${subject}-${r.period}`}>{LABEL[r.period]}</label>
            <span className="money">
              <input
                className="input" id={`limit-${subject}-${r.period}`} name={r.period} inputMode="decimal" autoComplete="off" placeholder="No limit"
                value={typed[r.period] ?? ""} onChange={(e) => setTyped((was) => ({ ...was, [r.period]: e.target.value }))} aria-describedby={`spent-${subject}-${r.period}`}
              />
            </span>
            <span className={`limits-spent${over ? " is-over" : ""}`} id={`spent-${subject}-${r.period}`}>
              ${r.spentUsd.toFixed(2)} spent {SPENT[r.period]}{r.limitUsd !== null && ` of $${r.limitUsd.toFixed(2)}`}
            </span>
          </div>
        );
      })}
      <div className="form-actions">
        <button type="submit" className="btn" disabled={pending} aria-busy={pending}>{rows.length === 1 ? "Save the limit" : "Save the limits"}</button>
      </div>
    </form>
  );
}
