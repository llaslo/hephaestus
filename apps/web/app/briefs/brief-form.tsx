"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import { submitBriefAction, type SubmitBriefState } from "../actions";
import { Callout } from "../ui/parts";
import { PATHS } from "./paths";

const CHOICES = [
  { value: "", name: "Suggest one for me", desc: "An agent reads the brief and suggests a path. You confirm it, or choose the other, before anything is written." },
  { value: "prd", name: PATHS.prd.name, desc: `${PATHS.prd.next} ${PATHS.prd.fits}` },
  { value: "epic", name: PATHS.epic.name, desc: `${PATHS.epic.next} ${PATHS.epic.fits}` },
];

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
      <div className="field">
        <span className="label" id="path-label">Path</span>
        <p className="help" id="path-help">How much is prepared before stories are written.</p>
        <div className="option-grid" role="radiogroup" aria-labelledby="path-label" aria-describedby="path-help">
          {CHOICES.map((c) => (
            <label key={c.value} className="option-card">
              <input type="radio" name="path" value={c.value} defaultChecked={c.value === ""} />
              <span className="option-card-title">{c.name}</span>
              <span className="option-card-desc">{c.desc}</span>
            </label>
          ))}
        </div>
      </div>
      <Callout kind="info" title="What happens next">
        On either path the stories are proposed as issues labelled for review, grouped under an epic.
        Nothing is built from an issue until a person approves it.
      </Callout>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={pending} aria-busy={pending}>Submit the brief</button>
        <Link className="btn btn-ghost" href="/briefs">Cancel</Link>
      </div>
    </form>
  );
}
