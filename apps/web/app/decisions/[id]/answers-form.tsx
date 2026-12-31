"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { decideAction, type DecideState } from "../../actions";
import { Callout } from "../../ui/parts";

/** The form's error, brought into view: the person is usually at the bottom of a long form when it appears. */
export function FormError({ error }: { error?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) box.current?.focus();
  }, [error]);
  return error ? <div ref={box} tabIndex={-1}><Callout kind="error" pre>{error}</Callout></div> : null;
}

/** One answer per question, in order. An empty answer tells the analyst nobody knows yet. */
export function AnswersForm(props: { decisionId: string; briefId: string; questions: string[] }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [answers, setAnswers] = useState<string[]>(props.questions.map(() => ""));
  const answered = answers.filter((a) => a.trim()).length;
  return (
    <>
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">Your answers</h2>
          <p className="section-desc">
            A sentence or two each. Leave an answer empty if nobody knows yet: it is then listed in the PRD as an open question
            instead of being guessed. You are asked only this once, and then the PRD is written.
          </p>
        </div>
        <form action={action} className="form" data-guard>
          <FormError error={state.error} />
          <input type="hidden" name="decisionId" value={props.decisionId} />
          <input type="hidden" name="briefId" value={props.briefId} />
          <input type="hidden" name="payload" value={JSON.stringify({ action: "answer", answers })} />
          {props.questions.map((q, i) => (
            <div className="field" key={q}>
              <label className="label" htmlFor={`a${i}`}>{i + 1}. {q}</label>
              <textarea
                className="textarea" id={`a${i}`} rows={3} maxLength={2000} placeholder="Leave empty if nobody knows yet"
                value={answers[i]} onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
              />
            </div>
          ))}
          <div className="form-actions">
            <button type="submit" className="btn btn-primary" disabled={pending} aria-busy={pending}>Send the answers</button>
            <span className="help">{answered} of {props.questions.length} answered</span>
          </div>
        </form>
      </section>
      <Reject subject="brief" decisionId={props.decisionId} briefId={props.briefId} action={action} pending={pending} />
    </>
  );
}

/** Rejecting ends the work and cannot be undone here, so it sits apart from the main button and asks first. */
export function Reject(props: { subject: string; decisionId: string; briefId?: string; action: (form: FormData) => void; pending: boolean }) {
  return (
    <div className="danger-zone">
      <div className="danger-zone-text">
        <p className="danger-zone-title">Reject the {props.subject}</p>
        <p className="danger-zone-desc">If this should not be built.</p>
      </div>
      <form action={props.action}>
        <input type="hidden" name="decisionId" value={props.decisionId} />
        {props.briefId && <input type="hidden" name="briefId" value={props.briefId} />}
        <button
          className="btn btn-danger" name="payload" value={JSON.stringify({ action: "reject", note: "" })} disabled={props.pending}
          onClick={(e) => {
            if (!confirm(`Reject the ${props.subject}? This cannot be undone here.`)) e.preventDefault();
          }}
        >
          Reject the {props.subject}
        </button>
      </form>
    </div>
  );
}
