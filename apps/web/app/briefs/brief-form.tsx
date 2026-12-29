"use client";
import { useActionState } from "react";
import { submitBriefAction, type SubmitBriefState } from "../actions";

export function BriefForm({ repos }: { repos: string[] }) {
  const [state, action, pending] = useActionState<SubmitBriefState, FormData>(submitBriefAction, {});
  return (
    <form action={action} className="decision">
      {state.error && <pre className="error">{state.error}</pre>}
      <label>
        What do you need, for whom, and why? Notes, an email or an existing PRD all work.
        <textarea name="brief" rows={10} required maxLength={20000} defaultValue={state.text ?? ""} />
      </label>
      {repos.length > 0 && (
        <label>
          Repository its stories will go to
          <select name="repo" defaultValue={repos[0]}>
            {repos.map((r) => <option key={r} value={r}>{r}</option>)}
            <option value="">Decide later</option>
          </select>
        </label>
      )}
      <p className="muted">
        Passwords, keys and email addresses are removed before the brief is saved. An analyst agent then writes a PRD, or asks you
        up to five questions first. Nothing is built until you approve the PRD.
      </p>
      <button type="submit" disabled={pending}>Submit the brief</button>
    </form>
  );
}
