import type { DecisionRequest, Request } from "@hephaestus/core";
import { label } from "../decisions/labels";
import { STATUS } from "../briefs/status";
import type { IconName } from "./icons";
import { Badge } from "./parts";

type Kind = Parameters<typeof Badge>[0]["kind"];
type Look = [kind: Kind, icon: IconName, spin?: boolean];

/**
 * The three states everything is in, worded the same on every page, and the one way out of them.
 * Working: agents or the worker will move it along. Waiting on you: nothing happens until a person answers.
 */
export type State = "working" | "waiting" | "done" | "rejected";
export const STATE: Record<State, string> = { working: "Working", waiting: "Waiting on you", done: "Done", rejected: "Rejected" };
const STATE_LOOK: Record<State, Look> = {
  working: ["info", "spinner", true],
  waiting: ["attention", "person"],
  done: ["success", "check-circle"],
  rejected: ["danger", "x-circle"],
};

/**
 * `waiting` is how many questions about it are open, counting the requests made from it.
 * A request marked as needing a person with no open question has been answered: the worker has it.
 */
export function stateOf(status: Request["status"], waiting: number): State {
  if (status === "rejected") return "rejected";
  if (status === "published" || status === "stories_ready") return "done";
  return waiting > 0 ? "waiting" : "working";
}

/** A brief's or request's state as a badge, with what is going on in words beside it. `words` replaces the usual ones where a page knows more. */
export function RequestStatus({ status, waiting, words }: { status: Request["status"]; waiting: number; words?: string }) {
  const state = stateOf(status, waiting);
  const [kind, icon, spin] = STATE_LOOK[state];
  const detail = words ?? (state === "waiting" ? (waiting === 1 ? "1 question needs your answer" : `${waiting} questions need your answer`) : status === "needs_human" ? "Your answer is being applied" : STATUS[status]);
  return (
    <span className="status">
      <Badge kind={kind} icon={icon} spin={spin}>{STATE[state]}</Badge>
      {state !== "rejected" && <span className="status-detail">{detail}</span>}
    </span>
  );
}

const OPERATION: Record<string, Look> = {
  running: ["info", "spinner", true],
  succeeded: ["success", "check"],
  failed_gate: ["danger", "x-circle"],
  failed_error: ["danger", "alert"],
  cancelled: ["neutral", "ban"],
  blocked: ["attention", "person"],
};

export function OperationStatus({ status }: { status: string }) {
  const [kind, icon, spin] = OPERATION[status] ?? (["neutral", "circle"] as Look);
  return <Badge kind={kind} icon={icon} spin={spin}>{status.replaceAll("_", " ")}</Badge>;
}

export function DecisionState({ ask }: { ask: Pick<DecisionRequest, "status" | "decision" | "decidedBy"> }) {
  if (ask.status === "open") return <Badge kind="attention" icon="person">{STATE.waiting}</Badge>;
  if (ask.status === "withdrawn") return <Badge kind="neutral" icon="ban">withdrawn</Badge>;
  const words = `${label(ask.decision ?? ask.status)}${ask.decidedBy ? ` by ${ask.decidedBy}` : ""}`;
  return ask.decision === "reject" ? <Badge kind="danger" icon="x-circle">{words}</Badge> : <Badge kind="success" icon="check">{words}</Badge>;
}
