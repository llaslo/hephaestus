"use client";
import { useActionState } from "react";
import type { BriefPath } from "@hephaestus/core";
import { decideAction, type DecideState } from "../../actions";
import { PATHS } from "../../briefs/paths";
import { Badge, Callout } from "../../ui/parts";
import { FormError, Reject } from "./answers-form";

/** Two paths side by side. The agent's suggestion is marked, with its reason above; either can be chosen. */
export function PathForm(props: { decisionId: string; briefId: string; suggested: BriefPath | null; reason: string }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  return (
    <>
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">Choose the path</h2>
          <p className="section-desc">An agent read the brief and suggests a path. Confirm it, or choose the other: the choice is yours.</p>
        </div>
        <div className="stack">
          <FormError error={state.error} />
          {props.suggested && <Callout kind="info" title={`Suggested: ${PATHS[props.suggested].name}`}>{props.reason}</Callout>}
          <form action={action} className="option-grid">
            <input type="hidden" name="decisionId" value={props.decisionId} />
            <input type="hidden" name="briefId" value={props.briefId} />
            {(["prd", "epic"] as const).map((path) => (
              <div key={path} className={`option-card${path === props.suggested ? " is-suggested" : ""}`}>
                <div className="option-card-head">
                  <h3 className="option-card-title">{PATHS[path].name}</h3>
                  {path === props.suggested && <Badge kind="attention" icon="check">Suggested</Badge>}
                </div>
                <p className="option-card-desc">{PATHS[path].next}</p>
                <p className="option-card-desc">{PATHS[path].fits}</p>
                <button
                  className={`btn${path === props.suggested ? " btn-primary" : ""}`} name="payload"
                  value={JSON.stringify({ action: "choose_path", path })} disabled={pending} aria-busy={pending}
                >
                  {PATHS[path].choose}
                </button>
              </div>
            ))}
          </form>
        </div>
      </section>
      <Reject subject="brief" decisionId={props.decisionId} briefId={props.briefId} action={action} pending={pending} />
    </>
  );
}
