"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { submitBriefAction, type SubmitBriefState } from "../actions";
import { Callout } from "../ui/parts";

const MAX = 20_000;

export function BriefForm({ repos }: { repos: string[] }) {
  const [state, action, pending] = useActionState<SubmitBriefState, FormData>(submitBriefAction, {});
  const [length, setLength] = useState(0);
  if (!repos.length) return <Callout kind="warning">No repository is configured. Set HEPH_REPOS in .env.local and restart, then submit a brief.</Callout>;
  return (
    <form action={action} className="form" data-guard>
      {state.error && <Callout kind="error" pre>{state.error}</Callout>}
      <div className="field">
        <label className="label" htmlFor="brief">The brief</label>
        <p className="help" id="brief-help">Passwords, keys and email addresses are removed before the brief is saved.</p>
        <textarea
          className="textarea" id="brief" name="brief" rows={12} required maxLength={MAX} aria-describedby="brief-help"
          defaultValue={state.text ?? ""} onChange={(e) => setLength(e.target.value.length)}
        />
        <div className="field-foot"><span /><span>{(length || (state.text ?? "").length).toLocaleString("en-US")} / {MAX.toLocaleString("en-US")}</span></div>
      </div>
      <div className="field">
        <label className="label" htmlFor="repo">Repository</label>
        <p className="help" id="repo-help">Its stories will be proposed in this repository, as issues.</p>
        <select className="select select-auto" id="repo" name="repo" required defaultValue={repos[0]} aria-describedby="repo-help">
          {repos.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
      </div>
      <Callout kind="info" title="What happens next">
        An analyst agent writes a PRD, or asks you up to five questions first. Once you approve the PRD, each requirement becomes stories,
        which are proposed as issues labelled for review. Nothing is built from an issue until a person approves it.
      </Callout>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={pending} aria-busy={pending}>Submit the brief</button>
        <Link className="btn btn-ghost" href="/briefs">Cancel</Link>
      </div>
    </form>
  );
}
