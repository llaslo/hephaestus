import type { Request } from "@hephaestus/core";
import { PATHS } from "../paths";

export type StepState = "done" | "current" | "waiting" | "rejected" | "upcoming";
export interface Step {
  label: string;
  state: StepState;
  note: string;
}

/** What the steps are worked out from: the parts of a brief's view that say how far it has come. */
export interface Progress {
  /** The path a person chose: a PRD first, or one epic with no PRD. Null until they have. */
  path: Request["path"];
  status: Request["status"];
  submitted: string;
  prd: { version: number; approved: boolean; audited: boolean } | null;
  approver: string | null;
  /** The type of the question waiting for a person, if there is one. */
  ask: string | null;
  approvalPending: boolean;
  /** How many epics there are. 0 until they are planned. */
  epics: number;
  /** What the stories are written from: each requirement of the PRD, or the one request of a brief without a PRD. */
  requirements: { status: Request["status"] | null; waiting: boolean }[];
  /** How many stories have been written so far. */
  stories: number;
}

const FINISHED: ReadonlySet<string | null> = new Set(["stories_ready", "rejected"]);

const pick = (waiting: boolean, current: boolean, done: boolean): StepState => (waiting ? "waiting" : current ? "current" : done ? "done" : "upcoming");
const person = "Waiting on you";

/**
 * A brief's stages, each as done, in progress, waiting for a person, or still to come: six with a PRD,
 * four without. Until the path is chosen, only the four that both paths share are shown.
 * A stage that waits for a person says so even when agents are also working on it.
 */
export function briefSteps(p: Progress): Step[] {
  const { status } = p;
  const [submitted, ...rest] = p.path === "epic" ? epicSteps(p) : p.path === "prd" ? prdSteps(p) : unchosenSteps(p);
  const steps = [submitted!, pathStep(p), ...rest];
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

/** Choosing the path: an agent suggests one and a person confirms it, unless the person picked it when they submitted the brief. */
function pathStep(p: Progress): Step {
  const answered = p.status === "needs_human" && !p.ask; // chosen, and the worker has not recorded it yet
  const state = pick(p.ask === "path", !p.path && (p.status === "open" || answered), p.path !== null);
  return { label: "Path chosen", state, note: state === "waiting" ? person : state === "done" ? PATHS[p.path!].name : state === "current" ? (answered ? "Recording your choice" : "An agent is suggesting one") : "" };
}

function unchosenSteps(p: Progress): Step[] {
  return [
    { label: "Brief submitted", state: "done", note: `${p.submitted} UTC` },
    { label: "Stories written", state: "upcoming", note: "" },
    { label: "Published", state: "upcoming", note: "" },
  ];
}

/** Without a PRD the brief is one epic and one request: naming the epic is quick, so it is part of writing the stories. */
function epicSteps(p: Progress): Step[] {
  const { status } = p;
  const request = p.requirements[0];
  const written = request?.status === "stories_ready";
  const waiting = status === "writing" && request?.waiting === true;
  const stories = p.stories === 1 ? "1 story" : `${p.stories} stories`;
  return [
    { label: "Brief submitted", state: "done", note: `${p.submitted} UTC` },
    (() => {
      const state = pick(waiting, !written && status !== "rejected" && !p.ask, written);
      return { label: "Stories written", state, note: state === "waiting" ? person : state === "done" ? stories : state === "upcoming" ? "" : p.epics === 0 ? "Naming the epic" : "Agents are writing" };
    })(),
    (() => {
      const state = pick(p.ask === "publish", written && status === "open", status === "published");
      return { label: "Published", state, note: state === "waiting" ? person : state === "current" ? "Publishing the stories" : state === "done" ? "As proposed issues" : "" };
    })(),
  ];
}

function prdSteps(p: Progress): Step[] {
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

  return [
    { label: "Brief submitted", state: "done", note: `${p.submitted} UTC` },
    (() => {
      const state = pick(p.ask === "clarify", !prd && (status === "open" || idle), prd !== null);
      return { label: "PRD drafted", state, note: state === "waiting" ? person : state === "current" ? "The PRD is being written" : state === "done" ? `Version ${prd!.version}` : "" };
    })(),
    (() => {
      const state = pick(p.ask === "prd_approval" || p.ask === "prd_draft_cap" || p.ask === "prd_change", prd !== null && !approved && (status === "open" || idle), approved);
      const working = p.approvalPending || idle ? "Recording your approval" : prd?.audited ? "Being redrafted" : "Being audited";
      return { label: "PRD approved", state, note: state === "waiting" ? person : state === "current" ? working : state === "done" ? `By ${p.approver ?? "a person"}` : "" };
    })(),
    (() => {
      // While a changed PRD waits for approval, the other requirements' stories are still being written.
      const state = pick(status === "writing" && waitingOn > 0, status === "writing" || planning || p.ask === "prd_change", allFinished || status === "published" || publishing);
      return { label: "Stories written", state, note: state === "waiting" ? `${waitingOn} waiting on you` : state === "upcoming" ? "" : planning ? "Planning the epics" : count };
    })(),
    (() => {
      const state = pick(p.ask === "untraced" || p.ask === "no_stories" || p.ask === "publish", publishing, status === "published");
      return { label: "Published", state, note: state === "waiting" ? person : state === "current" ? "Publishing the stories" : state === "done" ? "As proposed issues" : "" };
    })(),
  ];
}
