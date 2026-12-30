import type { DecisionRequest, Request } from "@hephaestus/core";
import { label } from "../decisions/labels";
import { STATUS } from "../briefs/status";
import type { IconName } from "./icons";
import { Badge } from "./parts";

type Kind = Parameters<typeof Badge>[0]["kind"];
type Look = [kind: Kind, icon: IconName, spin?: boolean];

const REQUEST: Record<Request["status"], Look> = {
  open: ["info", "spinner", true],
  needs_human: ["attention", "person"],
  prd_approved: ["info", "spinner", true],
  published: ["success", "check-circle"],
  stories_ready: ["success", "check"],
  rejected: ["danger", "x-circle"],
};

/** A brief's or request's status. `words` replaces the usual ones where a page knows more. */
export function RequestStatus({ status, words }: { status: Request["status"]; words?: string }) {
  const [kind, icon, spin] = REQUEST[status];
  return <Badge kind={kind} icon={icon} spin={spin}>{words ?? STATUS[status]}</Badge>;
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
  if (ask.status === "open") return <Badge kind="attention" icon="person">Waiting for an answer</Badge>;
  if (ask.status === "withdrawn") return <Badge kind="neutral" icon="ban">withdrawn</Badge>;
  const words = `${label(ask.decision ?? ask.status)}${ask.decidedBy ? ` by ${ask.decidedBy}` : ""}`;
  return ask.decision === "reject" ? <Badge kind="danger" icon="x-circle">{words}</Badge> : <Badge kind="success" icon="check">{words}</Badge>;
}
