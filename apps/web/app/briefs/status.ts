import type { Request } from "@hephaestus/core";

/** What is going on with a brief or request, in words. Shown beside its state: working, waiting on you, or done. */
export const STATUS: Record<Request["status"], string> = {
  open: "Agents are working on it",
  needs_human: "A question needs your answer",
  writing: "Stories are being written",
  published: "Published as proposed issues",
  stories_ready: "Stories ready",
  rejected: "Rejected",
};
