"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import { decideAction, type DecideState } from "../../actions";
import type { Explained } from "@hephaestus/core";
import { Callout } from "../../ui/parts";
import { Marked, Num } from "./marked";
import { ExampleNote, Examples } from "./reword-form";

/** The form's error, brought into view: the person is usually at the bottom of a long form when it appears. */
export function FormError({ error }: { error?: string }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error) box.current?.focus();
  }, [error]);
  return error ? <div ref={box} tabIndex={-1}><Callout kind="error" pre>{error}</Callout></div> : null;
}

/**
 * One answer per question, in order. An empty answer tells the analyst nobody knows yet.
 * With an explanation, each question shows the words of the brief it is about and example answers to start from.
 */
export function AnswersForm(props: { decisionId: string; briefId: string; questions: string[]; explained?: Explained | null }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [answers, setAnswers] = useState<string[]>(props.questions.map(() => ""));
  const [chosen, setChosen] = useState<(string | null)[]>(props.questions.map(() => null));
  const answered = answers.filter((a) => a.trim()).length;
  // One entry per question, in the questions' order. Anything else cannot be matched to them, and is not shown.
  const explained = props.explained?.problems.length === props.questions.length ? props.explained : null;
  const set = (i: number, value: string) => setAnswers(answers.map((a, j) => (j === i ? value : a)));
  return (
    <>
      {explained && explained.problems.some((p) => p.quote.trim()) && (
        <section className="section">
          <div className="section-header">
            <h2 className="section-title">Your brief, with what each question is about marked</h2>
            <p className="section-desc">Each number matches a question below.</p>
          </div>
          <Marked text={explained.text} quotes={explained.problems.map((p) => p.quote)} anchor="question-" />
        </section>
      )}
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
          {props.questions.map((q, i) => {
            const about = explained?.problems[i];
            const box = (
              <textarea
                className="textarea" id={`a${i}`} rows={3} maxLength={2000} placeholder="Leave empty if nobody knows yet"
                value={answers[i]} onChange={(e) => set(i, e.target.value)}
              />
            );
            if (!about) return <div className="field" key={q}><label className="label" htmlFor={`a${i}`}>{i + 1}. {q}</label>{box}</div>;
            return (
              <div className="field-group problem" key={q} id={`question-${i + 1}`}>
                <div className="field-group-header">
                  <label className="field-group-title" htmlFor={`a${i}`}><Num n={i + 1} /><span className="sr-only">Question {i + 1}: </span>{q}</label>
                </div>
                <div className="field-group-body">
                  <div>
                    {about.quote.trim() && <p className="problem-quote">You wrote: <q>{about.quote.trim()}</q></p>}
                    <p>{about.explanation}</p>
                  </div>
                  <Examples
                    id={`examples-${i}`} title="Example answers to start from" examples={about.examples} chosen={answers[i] === chosen[i] ? chosen[i]! : null}
                    onChoose={(e) => {
                      set(i, e);
                      setChosen(chosen.map((c, j) => (j === i ? e : c)));
                    }}
                  />
                  <div className="field">
                    <span className="label">Your answer</span>
                    {box}
                    <ExampleNote shown={answers[i] !== "" && answers[i] === chosen[i]} />
                  </div>
                </div>
              </div>
            );
          })}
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
