"use client";
import { useActionState } from "react";
import type { PublishPlan } from "@hephaestus/core";
import { decideAction, type DecideState } from "../../actions";
import { Callout } from "../../ui/parts";
import { FormError, Reject } from "./answers-form";

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * Exactly what publishing will create, and where: each epic as an issue and its stories as sub-issues.
 * Nothing is sent until the person confirms this list. If the stories change, they are asked again.
 */
export function PublishForm(props: { decisionId: string; briefId: string; plan: PublishPlan }) {
  const [state, action, pending] = useActionState<DecideState, FormData>(decideAction, {});
  const { plan } = props;
  const stories = plan.epics.reduce((n, e) => n + e.stories.length, 0);
  const issues = plan.epics.length + stories;
  return (
    <>
      <section className="section">
        <div className="section-header">
          <h2 className="section-title">What will be created<span className="count">{count(issues, "issue", "issues")}</span></h2>
          <p className="section-desc">
            In the GitHub repository <span className="mono">{plan.repo}</span>: {count(plan.epics.length, "epic", "epics")} and {count(stories, "story", "stories")}, as
            proposed issues. Each story is a sub-issue of its epic. Nothing is built from a story until a person approves it there.
          </p>
        </div>
        <ol className="publish-list">
          {plan.epics.map((epic, i) => (
            <li className="field-group" key={i}>
              <div className="field-group-header">
                <h3 className="field-group-title"><span className="row-group-kicker">Epic {i + 1}</span>{epic.title}</h3>
                <span className="help">{count(epic.stories.length, "story", "stories")}</span>
              </div>
              <ul className="field-group-body publish-stories">
                {epic.stories.map((title, j) => <li key={j}>{title}</li>)}
              </ul>
            </li>
          ))}
        </ol>
        <form action={action} className="form">
          <FormError error={state.error} />
          {plan.untraced.length > 0 && (
            <Callout kind="warning" live={false} title={`Left out: ${plan.untraced.join(", ")}`}>
              {plan.untraced.length === 1 ? "This requirement has no story" : "These requirements have no story"}, so nothing is created for {plan.untraced.length === 1 ? "it" : "them"}.
            </Callout>
          )}
          <input type="hidden" name="decisionId" value={props.decisionId} />
          <input type="hidden" name="briefId" value={props.briefId} />
          <div className="form-actions">
            <button className="btn btn-primary" name="payload" value={JSON.stringify({ action: "continue" })} disabled={pending} aria-busy={pending}>
              Publish {count(issues, "issue", "issues")}
            </button>
            <span className="help">They are created within a minute. This cannot be undone from here.</span>
          </div>
        </form>
      </section>
      <Reject subject="brief" decisionId={props.decisionId} briefId={props.briefId} action={action} pending={pending} />
    </>
  );
}
