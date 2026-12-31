"use client";
import { useActionState, useState, type ReactNode } from "react";
import type { Explained } from "@hephaestus/core";
import { rewordParts } from "@hephaestus/core/rewording";
import { decideAction, type DecideState } from "../../actions";
import { Callout } from "../../ui/parts";
import { kind } from "../labels";
import { FormError, Reject } from "./answers-form";
import { Marked, Num } from "./marked";

/** Marks a box whose text is still an example exactly as offered: a made-up wording, until the person makes it theirs. */
export function ExampleNote({ shown }: { shown: boolean }) {
  return shown ? <p className="example-note" role="status">This is an example, and its details are made up. Change it to say what you mean.</p> : null;
}

/** Better wordings to start from. Choosing one copies it into the box below, where it can be changed. */
export function Examples(props: { id: string; title: string; examples: string[]; chosen: string | null; onChoose: (example: string) => void }) {
  return (
    <div className="examples" role="group" aria-labelledby={props.id}>
      <p className="label" id={props.id}>{props.title}</p>
      {props.examples.map((e) => (
        <button type="button" className="example" key={e} aria-pressed={props.chosen === e} onClick={() => props.onChoose(e)}>
          <span>{e}</span>
          <span className="example-use">{props.chosen === e ? "Copied below" : "Use this"}</span>
        </button>
      ))}
    </div>
  );
}

/**
 * The person's own text with the words that stopped the work marked, and for each: what is wrong, better
 * wordings to start from, and a box for their own. Only what they put in a box is used, in place of the
 * marked words; everything else stays as they wrote it. What is sent is shown before they send it.
 */
export function RewordForm(props: {
  decisionId: string;
  briefId?: string;
  subject: "request" | "brief" | "requirement";
  explained: Explained;
  /** Set when the text is a requirement of an approved PRD: rewording it changes the PRD. */
  requirementRef?: string;
  /** The other ways to answer, which stay available below. */
  children?: ReactNode;
}) {
  const { text, problems } = props.explained;
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [values, setValues] = useState<string[]>(problems.map(() => ""));
  const [chosen, setChosen] = useState<(string | null)[]>(problems.map(() => null));
  const set = (i: number, value: string) => setValues(values.map((v, j) => (j === i ? value : v)));
  const quotes = problems.map((p) => p.quote);
  const replacements = values.flatMap((v, i) => (v.trim() ? [{ problem: i, text: v.trim() }] : []));
  const result = rewordParts(text, quotes, replacements);
  const subject = props.subject;

  return (
    <>
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">Your {subject}, with what stopped the work marked</h2>
          <p className="section-desc">
            Each number matches a problem below. Fix a problem by choosing a better wording or writing your own. The rest of your {subject} stays exactly as you wrote it.
          </p>
        </div>
        <Marked text={text} quotes={quotes} anchor="problem-" changed={values.map((v) => v.trim() !== "")} />
      </section>

      <section className="section">
        <form action={action} className="form" data-guard>
          <FormError error={state.error} />
          <input type="hidden" name="decisionId" value={props.decisionId} />
          {props.briefId && <input type="hidden" name="briefId" value={props.briefId} />}
          <input type="hidden" name="payload" value={JSON.stringify({ action: "reword", replacements })} />
          <ol className="problems">
            {problems.map((p, i) => {
              const missing = !p.quote.trim();
              return (
                <li className="field-group problem" key={i} id={`problem-${i + 1}`}>
                  <div className="field-group-header">
                    <h3 className="field-group-title"><Num n={i + 1} /><span className="sr-only">Problem {i + 1}: </span>{kind(p.kind)}</h3>
                  </div>
                  <div className="field-group-body">
                    <div>
                      <p className="problem-quote">{missing ? "Something is missing from your text." : <>You wrote: <q>{p.quote.trim()}</q></>}</p>
                      <p>{p.explanation}</p>
                    </div>
                    <Examples
                      id={`examples-${i}`} title="Better wordings to start from" examples={p.examples} chosen={values[i] === chosen[i] ? chosen[i]! : null}
                      onChoose={(e) => {
                        set(i, e);
                        setChosen(chosen.map((c, j) => (j === i ? e : c)));
                      }}
                    />
                    <div className="field">
                      <label className="label" htmlFor={`reword-${i}`}>{missing ? `Your wording, to add to the ${subject}` : "Your wording, in place of the marked words"}</label>
                      <p className="help" id={`reword-${i}-help`}>Leave empty to keep this part as it is.</p>
                      <textarea
                        className="textarea" id={`reword-${i}`} aria-describedby={`reword-${i}-help`} rows={3} maxLength={1000}
                        value={values[i]} onChange={(e) => set(i, e.target.value)}
                      />
                      <ExampleNote shown={values[i] !== "" && values[i] === chosen[i]} />
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>

          <div className="field">
            <span className="label" id="preview-label">Your {subject} as it will be sent</span>
            {"problems" in result ? (
              <Callout kind="error" pre live={false}>{result.problems.join("\n")}</Callout>
            ) : (
              <blockquote className="quote marked" aria-labelledby="preview-label" aria-live="polite">
                {result.parts.map((part, i) => (part.problem === null ? <span key={i}>{part.text}</span> : <ins className="hl-new" key={i}>{part.text}</ins>))}
              </blockquote>
            )}
          </div>

          {props.requirementRef && (
            <Callout kind="info" live={false} title={`This is requirement ${props.requirementRef} of an approved PRD.`}>
              Rewording it changes the PRD, so you are asked to approve the PRD again first. Only this requirement is then written again. The others keep their stories.
            </Callout>
          )}

          <div className="form-actions is-sticky">
            <button type="submit" className="btn btn-primary" disabled={pending || replacements.length === 0 || "problems" in result} aria-busy={pending}>
              Send the reworded {subject}
            </button>
            <span className="help">
              {replacements.length === 0 ? "Reword at least one problem to send it." : `${replacements.length} of ${problems.length} reworded. ${props.requirementRef ? "The PRD is then shown for approval." : "It is then read again from the start."}`}
            </span>
          </div>
        </form>
      </section>

      {props.children && (
        <details className="advanced">
          <summary>Advanced: correct the features or stories yourself</summary>
          <div className="advanced-body">{props.children}</div>
        </details>
      )}
      <Reject subject={subject} decisionId={props.decisionId} briefId={props.briefId} action={action} pending={pending} />
    </>
  );
}
