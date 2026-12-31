"use client";
import { useActionState, useState } from "react";
import { decideAction, type DecideState } from "../../actions";
import { Icon } from "../../ui/icons";
import { FormError, Reject } from "./answers-form";

interface Feature {
  feature: string;
  story: string;
}

/**
 * Three ways to answer: reject, continue (only when the factory itself stopped), or rewrite.
 * "Proceed" replaces the plan: these features, for this role. A story left in a box is approved as
 * written, by you; an empty box is written and reviewed again.
 */
export function DecisionForm(props: {
  decisionId: string;
  /** The brief to return to afterwards, for a question about a brief or one of its requirements. */
  briefId?: string;
  /** What continuing means here, when the question allows it. */
  continueLabel?: string;
  /** False for a question about a brief, which has no plan to correct. */
  canProceed: boolean;
  subject: "request" | "brief" | "requirement";
  role: string;
  features: Feature[];
  request: string;
  /** Leave out the reject button: the form around this one has it. */
  noReject?: boolean;
}) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [role, setRole] = useState(props.role);
  const [features, setFeatures] = useState<Feature[]>(props.features.length ? props.features : [{ feature: props.request, story: "" }]);
  // No plan yet means triage stopped before making one: the answer is a better request.
  const rewrite = props.features.length === 0;
  const set = (i: number, patch: Partial<Feature>) => setFeatures(features.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const proceed = JSON.stringify({ action: "proceed", role, features: features.map((f) => ({ feature: f.feature, story: f.story.trim() || null })) });
  const hidden = (
    <>
      <input type="hidden" name="decisionId" value={props.decisionId} />
      {props.briefId && <input type="hidden" name="briefId" value={props.briefId} />}
    </>
  );

  return (
    <>
      <FormError error={state.error} />
      {props.continueLabel && (
        <section className="section">
          <div className="section-header"><h2 className="section-title">Your answer</h2></div>
          <form action={action} className="choice-row">
            {hidden}
            <button className="btn btn-primary" name="payload" value={JSON.stringify({ action: "continue" })} disabled={pending} aria-busy={pending}>{props.continueLabel}</button>
            {props.canProceed && <span className="help">or {rewrite ? `rewrite the ${props.subject}` : "correct the plan"} below.</span>}
          </form>
        </section>
      )}
      {props.canProceed && (
        <section className="section">
          <div className="section-header">
            <h2 className="section-title">{rewrite ? `Rewrite the ${props.subject} so it answers the question` : "Correct the plan"}</h2>
            <p className="section-desc">
              {rewrite
                ? `This starts as the original ${props.subject}. Edit it so the question above no longer applies, and say who it is for. A story is then written and checked from your version.`
                : "These are the role and features the agents worked from. Edit them, keep or edit each story, or clear a story to have it written again."}
            </p>
          </div>
          <form action={action} className="form" data-guard>
            {hidden}
            <input type="hidden" name="payload" value={proceed} />
            <div className="field">
              <label className="label" htmlFor="role">Who it is for</label>
              <p className="help" id="role-help">The role in &quot;As a …&quot;.</p>
              <input className="input" id="role" aria-describedby="role-help" value={role} onChange={(e) => setRole(e.target.value)} required placeholder="for example: customer" />
            </div>
            <div className="field-list">
              {features.map((f, i) => (
                <fieldset className="field-group" key={i}>
                  <legend><span className="sr-only">Feature {i + 1}</span></legend>
                  <div className="field-group-header">
                    <span className="field-group-title">Feature {i + 1}</span>
                    {features.length > 1 && (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setFeatures(features.filter((_, j) => j !== i))}><Icon name="trash" />Remove feature {i + 1}</button>
                    )}
                  </div>
                  <div className="field-group-body">
                    <div className="field">
                      <label className="label" htmlFor={`f${i}`}>What should be built, as a standalone request</label>
                      <textarea className="textarea" id={`f${i}`} rows={3} required value={f.feature} onChange={(e) => set(i, { feature: e.target.value, story: "" })} />
                    </div>
                    <div className="field">
                      <label className="label" htmlFor={`s${i}`}>Story <span className="optional">optional</span></label>
                      <p className="help" id={`s${i}-help`}>Leave empty to have it written and reviewed again. Text here is approved as written, by you. Changing the feature clears it.</p>
                      <textarea className="textarea textarea-mono" id={`s${i}`} aria-describedby={`s${i}-help`} rows={10} value={f.story} onChange={(e) => set(i, { story: e.target.value })} />
                    </div>
                  </div>
                </fieldset>
              ))}
              <button type="button" className="btn btn-sm field-list-add" onClick={() => setFeatures([...features, { feature: "", story: "" }])}><Icon name="plus" />Add a feature</button>
            </div>
            <div className="form-actions is-sticky">
              <button type="submit" className={`btn${props.continueLabel ? "" : " btn-primary"}`} disabled={pending} aria-busy={pending}>
                {rewrite ? `Send the rewritten ${props.subject}` : "Approve and continue"}
              </button>
            </div>
          </form>
        </section>
      )}
      {!props.noReject && <Reject subject={props.subject} decisionId={props.decisionId} briefId={props.briefId} action={action} pending={pending} />}
    </>
  );
}
