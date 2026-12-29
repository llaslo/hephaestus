"use client";
import { useActionState } from "react";
import { submitBriefAction, type SubmitBriefState } from "../actions";

export function BriefForm({ repos }: { repos: string[] }) {
  const [state, action, pending] = useActionState<SubmitBriefState, FormData>(submitBriefAction, {});
  if (!repos.length) return <p className="warn">No repository is configured. Set HEPH_REPOS in .env.local and restart, then submit a brief.</p>;
  return (
    <form action={action} className="decision">
      {state.error && <pre className="error">{state.error}</pre>}
      <label>
        What do you need, for whom, and why? Notes, an email or an existing PRD all work.
        <textarea name="brief" rows={10} required maxLength={20000} defaultValue={state.text ?? ""} />
      </label>
      <label>
        Repository its stories will be proposed in, as issues
        <select name="repo" required defaultValue={repos[0]}>
          {repos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </label>
      <p className="muted">
        Passwords, keys and email addresses are removed before the brief is saved. An analyst agent then writes a PRD, or asks you
        up to five questions first. Once you approve the PRD, each requirement becomes stories, which are proposed as issues labelled
        for review. Nothing is built from an issue until a person approves it.
      </p>
      <button type="submit" disabled={pending}>Submit the brief</button>
    </form>
  );
}
