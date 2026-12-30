import type { BriefPath } from "@hephaestus/core";

/** The two paths a brief can take, in the words every page uses for them. */
export const PATHS: Record<BriefPath, { name: string; choose: string; next: string; fits: string }> = {
  prd: {
    name: "PRD first",
    choose: "Write a PRD first",
    next: "An analyst writes a PRD, and you approve it before any story is written.",
    fits: "For several capabilities, several kinds of user, or a scope that is still open.",
  },
  epic: {
    name: "One epic",
    choose: "Go straight to one epic",
    next: "Stories are written straight from the brief, with no PRD and no approval before them.",
    fits: "For one capability or one change that a few stories can cover.",
  },
};

export const isPath = (value: unknown): value is BriefPath => value === "prd" || value === "epic";
