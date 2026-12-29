"use client";
import { useActionState, useState } from "react";
import { decideAction, type DecideState } from "../../actions";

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
}) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [role, setRole] = useState(props.role);
  const [features, setFeatures] = useState<Feature[]>(props.features.length ? props.features : [{ feature: props.request, story: "" }]);
  // No plan yet means triage stopped before making one: the answer is a better request.
  const rewrite = props.features.length === 0;
  const set = (i: number, patch: Partial<Feature>) => setFeatures(features.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const proceed = JSON.stringify({ action: "proceed", role, features: features.map((f) => ({ feature: f.feature, story: f.story.trim() || null })) });

  return (
    <>
      {state.error && <pre className="error">{state.error}</pre>}
      <h2>Your answer</h2>
      <form action={action} className="inline">
        <input type="hidden" name="decisionId" value={props.decisionId} />
        {props.briefId && <input type="hidden" name="briefId" value={props.briefId} />}
        {props.continueLabel && (
          <button name="payload" value={JSON.stringify({ action: "continue" })} disabled={pending}>{props.continueLabel}</button>
        )}
        <button name="payload" value={JSON.stringify({ action: "reject", note: "" })} disabled={pending}>Reject the {props.subject}</button>
        {props.canProceed && <span className="muted">or {rewrite ? `rewrite the ${props.subject}` : "correct the plan"} below.</span>}
      </form>
      {props.canProceed && <>
      <h2>{rewrite ? `Rewrite the ${props.subject} so it answers the question` : "Correct the plan"}</h2>
      <p className="muted">
        {rewrite
          ? `This starts as the original ${props.subject}. Edit it so the question above no longer applies, and say who it is for. Agents then write and review a story from your version.`
          : "These are the role and features the agents worked from. Edit them, keep or edit each story, or clear a story to have it written again."}
      </p>
      <form action={action} className="decision">
        <input type="hidden" name="decisionId" value={props.decisionId} />
        {props.briefId && <input type="hidden" name="briefId" value={props.briefId} />}
        <input type="hidden" name="payload" value={proceed} />
        <label>
          Who it is for (the role in &quot;As a …&quot;)
          <input value={role} onChange={(e) => setRole(e.target.value)} required placeholder="for example: customer" />
        </label>
        {features.map((f, i) => (
          <fieldset key={i}>
            <legend>Feature {i + 1}</legend>
            <label>
              What should be built, as a standalone request
              <textarea rows={3} required value={f.feature} onChange={(e) => set(i, { feature: e.target.value, story: "" })} />
            </label>
            <label>
              Story (leave empty to have it written and reviewed again; text here is approved as written, by you)
              <textarea rows={10} value={f.story} onChange={(e) => set(i, { story: e.target.value })} />
            </label>
            {features.length > 1 && (
              <button type="button" onClick={() => setFeatures(features.filter((_, j) => j !== i))}>Remove feature {i + 1}</button>
            )}
          </fieldset>
        ))}
        <p>
          <button type="button" onClick={() => setFeatures([...features, { feature: "", story: "" }])}>Add a feature</button>
        </p>
        <p className="muted">Changing a feature clears its story, so the new text is written from scratch.</p>
        <button type="submit" disabled={pending}>{rewrite ? `Send the rewritten ${props.subject}` : "Approve and continue"}</button>
      </form>
      </>}
    </>
  );
}
