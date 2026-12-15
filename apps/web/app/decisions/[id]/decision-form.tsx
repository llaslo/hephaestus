"use client";
import { useActionState, useState } from "react";
import { decideAction, type DecideState } from "../../actions";

interface Feature {
  feature: string;
  story: string;
}

/**
 * "Proceed" replaces the plan: these features, for this role. A story left in a box is approved as
 * written, by you; an empty box is written and reviewed again.
 */
export function DecisionForm(props: { decisionId: string; canContinue: boolean; role: string; features: Feature[] }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [role, setRole] = useState(props.role);
  const [features, setFeatures] = useState<Feature[]>(props.features.length ? props.features : [{ feature: "", story: "" }]);
  const set = (i: number, patch: Partial<Feature>) => setFeatures(features.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const proceed = JSON.stringify({ action: "proceed", role, features: features.map((f) => ({ feature: f.feature, story: f.story.trim() || null })) });

  return (
    <>
      {state.error && <pre className="error">{state.error}</pre>}
      <h2>Your answer</h2>
      <form action={action} className="decision">
        <input type="hidden" name="decisionId" value={props.decisionId} />
        <input type="hidden" name="payload" value={proceed} />
        <label>
          Role
          <input value={role} onChange={(e) => setRole(e.target.value)} placeholder="customer service representative" />
        </label>
        {features.map((f, i) => (
          <fieldset key={i}>
            <legend>Feature {i + 1}</legend>
            <label>
              What should be built, as a standalone request
              <textarea rows={3} value={f.feature} onChange={(e) => set(i, { feature: e.target.value, story: "" })} />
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
        <button type="submit" disabled={pending}>Approve and continue</button>
      </form>
      <form action={action} className="inline">
        <input type="hidden" name="decisionId" value={props.decisionId} />
        {props.canContinue && (
          <button name="payload" value={JSON.stringify({ action: "continue" })} disabled={pending}>Continue from where it stopped</button>
        )}
        <button name="payload" value={JSON.stringify({ action: "reject", note: "" })} disabled={pending}>Reject the request</button>
      </form>
    </>
  );
}
