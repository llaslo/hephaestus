"use client";
import { useActionState, useState } from "react";
import type { Prd } from "@hephaestus/core";
import { decideAction, type DecideState } from "../../actions";
import { RejectBrief } from "./answers-form";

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
      {state.error && <pre className="error">{state.error}</pre>}
      <h2>The PRD</h2>
      <p className="muted">
        Edit anything that is wrong. Each requirement becomes its own stories, so it must make sense read alone.
      </p>
      <form action={action} className="decision">
        <input type="hidden" name="decisionId" value={props.decisionId} />
        <input type="hidden" name="briefId" value={props.briefId} />
        <input type="hidden" name="payload" value={JSON.stringify({ action: "approve_prd", prd })} />
        <label>
          Title
          <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={120} />
        </label>
        <label>
          Problem: what is missing today, and for whom
          <textarea rows={3} value={problem} onChange={(e) => setProblem(e.target.value)} required maxLength={1500} />
        </label>
        <label>
          Users, one role per line
          <textarea rows={2} value={users} onChange={(e) => setUsers(e.target.value)} required />
        </label>
        {requirements.map((text, i) => (
          <fieldset key={i}>
            <legend>Requirement R{i + 1}</legend>
            <textarea
              rows={4} required maxLength={1000} aria-label={`Requirement R${i + 1}`} value={text}
              onChange={(e) => setRequirements(requirements.map((r, j) => (j === i ? e.target.value : r)))}
            />
            {requirements.length > 1 && (
              <button type="button" onClick={() => setRequirements(requirements.filter((_, j) => j !== i))}>Remove R{i + 1}</button>
            )}
          </fieldset>
        ))}
        <p>
          <button type="button" onClick={() => setRequirements([...requirements, ""])}>Add a requirement</button>
        </p>
        <label>
          Out of scope, one item per line
          <textarea rows={2} value={outOfScope} onChange={(e) => setOutOfScope(e.target.value)} />
        </label>
        <label>
          Open questions, one per line: what nobody has decided yet
          <textarea rows={4} value={openQuestions} onChange={(e) => setOpenQuestions(e.target.value)} />
        </label>
        {open > 0 && (
          <p className="warn">
            {open === 1 ? "1 open question is" : `${open} open questions are`} still listed. To settle one, write the decision into its
            requirement and delete the line. Any you leave are approved as undecided, and the stories will leave those details open.
            {security && " One is a security question: approving with it still listed accepts the requirement as written, risk included."}
          </p>
        )}
        <p className="muted">Approving records you as the approver of exactly the text above.</p>
        <button type="submit" disabled={pending}>Approve this PRD</button>
      </form>
      <RejectBrief {...props} action={action} pending={pending} />
    </>
  );
}
