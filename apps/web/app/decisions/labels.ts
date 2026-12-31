/** How a question was answered, in words. Why it was raised is in `guide.ts`. Anything not listed reads well enough as it is. */
const LABELS: Record<string, string> = {
  choose_path: "path chosen",
  approve_prd: "PRD approved",
  answer: "questions answered",
  proceed: "corrected and continued",
  reword: "reworded",
  continue: "continued",
  reject: "rejected",
};

export const label = (key: string): string => LABELS[key] ?? key.replaceAll("_", " ");

/** What is wrong with the marked words, as a short heading. The explanation beside it says it in full. */
const KINDS: Record<string, string> = {
  unmeasurable: "Cannot be checked",
  vague: "Too vague",
  conflict: "Contradicts another part",
  no_actor: "Does not say who",
  missing_detail: "A detail is missing",
  not_a_feature: "Not something to build",
  security: "A security or privacy risk",
};

export const kind = (key: string): string => KINDS[key] ?? key.replaceAll("_", " ");
