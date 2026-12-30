/** Why a question was raised, and how it was answered, in words. Anything not listed reads well enough as it is. */
const LABELS: Record<string, string> = {
  path: "the path needs choosing",
  choose_path: "path chosen",
  clarify: "the analyst has questions",
  prd_approval: "PRD ready to approve",
  prd_draft_cap: "PRD still has problems",
  approve_prd: "PRD approved",
  answer: "questions answered",
  untraced: "requirements without a story",
  no_stories: "nothing to publish",
};

export const label = (key: string): string => LABELS[key] ?? key.replaceAll("_", " ");
