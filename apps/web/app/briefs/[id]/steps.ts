import type { Request } from "@hephaestus/core";

export type StepState = "done" | "current" | "waiting" | "rejected" | "upcoming";
export interface Step {
  label: string;
  state: StepState;
  note: string;
}

/** What the steps are worked out from: the parts of a brief's view that say how far it has come. */
export interface Progress {
  status: Request["status"];
  submitted: string;
  prd: { version: number; approved: boolean; audited: boolean } | null;
  approver: string | null;
  /** The type of the question waiting for a person, if there is one. */
  ask: string | null;
  approvalPending: boolean;
  /** How many epics the PRD's requirements were grouped into. 0 until they are planned. */
  epics: number;
  requirements: { status: Request["status"] | null; waiting: boolean }[];
}

const FINISHED: ReadonlySet<string | null> = new Set(["stories_ready", "rejected"]);

/**
 * A brief's five stages, each as done, in progress, waiting for a person, or still to come.
 * A stage that waits for a person says so even when agents are also working on it.
 */
export function briefSteps(p: Progress): Step[] {
  const { status, prd, requirements: reqs } = p;
  const idle = status === "needs_human" && !p.ask; // answered, and the worker has not picked it up yet
  const approved = prd?.approved ?? false;
  const written = reqs.filter((r) => r.status === "stories_ready").length;
  const waitingOn = reqs.filter((r) => r.waiting).length;
  const allFinished = approved && reqs.length > 0 && reqs.every((r) => FINISHED.has(r.status));
  // An approved brief is open twice: while its epics are planned, and again when its stories are published.
  const planning = status === "open" && approved && !p.approvalPending && p.epics === 0;
  const publishing = status === "open" && approved && !p.approvalPending && !planning;
  const epics = p.epics === 1 ? "1 epic" : `${p.epics} epics`;
  const count = reqs.length ? `${p.epics ? `${epics} · ` : ""}${written} of ${reqs.length} requirements` : "";

  const pick = (waiting: boolean, current: boolean, done: boolean): StepState => (waiting ? "waiting" : current ? "current" : done ? "done" : "upcoming");
  const person = "Waiting for a person";
  const steps: Step[] = [
    { label: "Brief submitted", state: "done", note: `${p.submitted} UTC` },
    (() => {
      const state = pick(p.ask === "clarify", !prd && (status === "open" || idle), prd !== null);
      return { label: "PRD drafted", state, note: state === "waiting" ? person : state === "current" ? "The analyst is writing" : state === "done" ? `Version ${prd!.version}` : "" };
    })(),
    (() => {
      const state = pick(p.ask === "prd_approval" || p.ask === "prd_draft_cap", prd !== null && !approved && (status === "open" || idle), approved);
      const working = p.approvalPending || idle ? "Recording your approval" : prd?.audited ? "Being redrafted" : "Being audited";
      return { label: "PRD approved", state, note: state === "waiting" ? person : state === "current" ? working : state === "done" ? `By ${p.approver ?? "a person"}` : "" };
    })(),
    (() => {
      const state = pick(status === "writing" && waitingOn > 0, status === "writing" || planning, allFinished || status === "published" || publishing);
      return { label: "Stories written", state, note: state === "waiting" ? `${waitingOn} waiting for a person` : state === "upcoming" ? "" : planning ? "Planning the epics" : count };
    })(),
    (() => {
      const state = pick(p.ask === "untraced" || p.ask === "no_stories", publishing, status === "published");
      return { label: "Published", state, note: state === "waiting" ? person : state === "current" ? "Publishing the stories" : state === "done" ? "As proposed issues" : "" };
    })(),
  ];

  const firstOpen = steps.findIndex((s) => s.state !== "done");
  if (status === "rejected" && firstOpen >= 0) {
    return steps.map((s, i) => (i < firstOpen ? s : i === firstOpen ? { ...s, state: "rejected", note: "Rejected" } : { ...s, state: "upcoming", note: "" }));
  }
  // A question of a kind not named above still stops the brief where it stands.
  if (status === "needs_human" && p.ask && !steps.some((s) => s.state === "waiting") && firstOpen >= 0) {
    steps[firstOpen] = { ...steps[firstOpen]!, state: "waiting", note: person };
  }
  return steps;
}
