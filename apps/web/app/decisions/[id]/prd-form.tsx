"use client";
import { useActionState, useEffect, useRef, useState } from "react";
import type { Prd } from "@hephaestus/core";
import { decideAction, type DecideState } from "../../actions";
import { Icon } from "../../ui/icons";
import { Callout } from "../../ui/parts";
import { FormError, Reject } from "./answers-form";

const lines = (text: string) => text.split("\n").map((l) => l.trim()).filter(Boolean);

/**
 * The PRD, editable. Approving signs exactly what is in the form, so an edit needs no separate save.
 * Requirements are numbered by their position: R1, R2, ...
 */
export function PrdForm(props: { decisionId: string; briefId: string; prd: Prd }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const [title, setTitle] = useState(props.prd.title);
  const [problem, setProblem] = useState(props.prd.problem);
  const [users, setUsers] = useState(props.prd.users.join("\n"));
  const [requirements, setRequirements] = useState(props.prd.requirements.map((r) => r.text));
  const [outOfScope, setOutOfScope] = useState(props.prd.out_of_scope.join("\n"));
  const [openQuestions, setOpenQuestions] = useState(props.prd.open_questions.join("\n"));
  // After adding or removing a requirement, the keyboard goes to the one that makes sense next.
  const list = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<number | null>(null);
  useEffect(() => {
    if (focus === null) return;
    list.current?.querySelectorAll("textarea")[focus]?.focus();
    setFocus(null);
  }, [focus]);
  const prd: Prd = {
    title: title.trim(),
    problem: problem.trim(),
    users: lines(users),
    requirements: requirements.map((text, i) => ({ id: `R${i + 1}`, text: text.trim() })),
    out_of_scope: lines(outOfScope),
    open_questions: lines(openQuestions),
  };
  const open = prd.open_questions.length;
  const security = prd.open_questions.some((q) => /^security:/i.test(q));

  return (
    <>
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">The PRD</h2>
          <p className="section-desc">Edit anything that is wrong. Each requirement becomes its own stories, so it must make sense read alone.</p>
        </div>
        <form action={action} className="form" data-guard>
          <FormError error={state.error} />
          <input type="hidden" name="decisionId" value={props.decisionId} />
          <input type="hidden" name="briefId" value={props.briefId} />
          <input type="hidden" name="payload" value={JSON.stringify({ action: "approve_prd", prd })} />
          <div className="field">
            <label className="label" htmlFor="prd-title">Title</label>
            <input className="input" id="prd-title" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
          </div>
          <div className="field">
            <label className="label" htmlFor="prd-problem">Problem</label>
            <p className="help" id="prd-problem-help">What is missing today, and for whom.</p>
            <textarea className="textarea" id="prd-problem" aria-describedby="prd-problem-help" rows={3} value={problem} onChange={(e) => setProblem(e.target.value)} required maxLength={1500} />
          </div>
          <div className="field">
            <label className="label" htmlFor="prd-users">Users</label>
            <p className="help" id="prd-users-help">One role per line.</p>
            <textarea className="textarea" id="prd-users" aria-describedby="prd-users-help" rows={2} value={users} onChange={(e) => setUsers(e.target.value)} required />
          </div>

          <div className="field">
            <span className="label" id="reqs-label">Requirements</span>
            <p className="help">Numbered by position. Removing one renumbers those after it.</p>
            <div className="field-list" role="group" aria-labelledby="reqs-label" ref={list}>
              {requirements.map((text, i) => (
                <fieldset className="field-group" key={i}>
                  <legend><span className="sr-only">Requirement R{i + 1}</span></legend>
                  <div className="field-group-header">
                    <span className="field-group-title"><span className="ref">R{i + 1}</span></span>
                    {requirements.length > 1 && (
                      <button
                        type="button" className="btn btn-ghost btn-sm"
                        onClick={() => {
                          setRequirements(requirements.filter((_, j) => j !== i));
                          setFocus(Math.max(0, i - 1));
                        }}
                      >
                        <Icon name="trash" />Remove R{i + 1}
                      </button>
                    )}
                  </div>
                  <div className="field-group-body is-flush">
                    <textarea
                      className="textarea" rows={4} required maxLength={1000} aria-label={`Requirement R${i + 1}`} value={text}
                      onChange={(e) => setRequirements(requirements.map((r, j) => (j === i ? e.target.value : r)))}
                    />
                  </div>
                </fieldset>
              ))}
              <button
                type="button" className="btn btn-sm field-list-add"
                onClick={() => {
                  setRequirements([...requirements, ""]);
                  setFocus(requirements.length);
                }}
              >
                <Icon name="plus" />Add a requirement
              </button>
            </div>
          </div>

          <div className="field">
            <label className="label" htmlFor="prd-oos">Out of scope <span className="optional">optional</span></label>
            <p className="help" id="prd-oos-help">One item per line.</p>
            <textarea className="textarea" id="prd-oos" aria-describedby="prd-oos-help" rows={2} value={outOfScope} onChange={(e) => setOutOfScope(e.target.value)} />
          </div>
          <div className="field">
            <label className="label" htmlFor="prd-open">Open questions <span className="optional">optional</span></label>
            <p className="help" id="prd-open-help">One per line: what nobody has decided yet.</p>
            <textarea className="textarea" id="prd-open" aria-describedby="prd-open-help" rows={4} value={openQuestions} onChange={(e) => setOpenQuestions(e.target.value)} />
          </div>

          {open > 0 && (
            <Callout kind="warning" live title={`${open === 1 ? "1 open question is" : `${open} open questions are`} still listed.`}>
              To settle one, write the decision into its requirement and delete the line. Any you leave are approved as undecided, and the
              stories will leave those details open.
              {security && " One is a security question: approving with it still listed accepts the requirement as written, risk included."}
            </Callout>
          )}

          <div className="form-actions is-sticky">
            <button type="submit" className="btn btn-primary" disabled={pending} aria-busy={pending}>Approve this PRD</button>
            <p className="help">Approving records you as the approver of exactly the text above.</p>
          </div>
        </form>
      </section>
      <Reject subject="brief" decisionId={props.decisionId} briefId={props.briefId} action={action} pending={pending} />
    </>
  );
}
