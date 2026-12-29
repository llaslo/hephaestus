import type { Request } from "@hephaestus/core";

/** A brief's status in words. */
export const STATUS: Record<Request["status"], string> = {
  open: "Agents are working on it",
  needs_human: "Waiting for a person",
  prd_approved: "PRD approved",
  stories_ready: "Stories ready",
  rejected: "Rejected",
};
