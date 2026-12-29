"use client";
import { useActionState, useState } from "react";
import { decideAction, type DecideState } from "../../actions";

/** One answer per question, in order. An empty answer tells the analyst nobody knows yet. */
export function AnswersForm(props: { decisionId: string; briefId: string; questions: string[] }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [answers, setAnswers] = useState<string[]>(props.questions.map(() => ""));
  return (
    <>
      {state.error && <pre className="error">{state.error}</pre>}
      <h2>Your answers</h2>
      <p className="muted">
        A sentence or two each. Leave an answer empty if nobody knows yet: the analyst will list it in the PRD as an open question
        instead of guessing. The analyst asks only this once, then writes the PRD.
      </p>
      <form action={action} className="decision">
        <input type="hidden" name="decisionId" value={props.decisionId} />
        <input type="hidden" name="briefId" value={props.briefId} />
        <input type="hidden" name="payload" value={JSON.stringify({ action: "answer", answers })} />
        {props.questions.map((q, i) => (
          <label key={q}>
            {i + 1}. {q}
            <textarea rows={3} maxLength={2000} value={answers[i]} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))} />
          </label>
        ))}
        <button type="submit" disabled={pending}>Send the answers</button>
      </form>
      <RejectBrief {...props} action={action} pending={pending} />
    </>
  );
}

export function RejectBrief(props: { decisionId: string; briefId: string; action: (form: FormData) => void; pending: boolean }) {
  return (
    <form action={props.action} className="inline reject">
      <input type="hidden" name="decisionId" value={props.decisionId} />
      <input type="hidden" name="briefId" value={props.briefId} />
      <span className="muted">Or, if this should not be built:</span>
      <button name="payload" value={JSON.stringify({ action: "reject", note: "" })} disabled={props.pending}>Reject the brief</button>
    </form>
  );
}
