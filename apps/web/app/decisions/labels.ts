/** How a question was answered, in words. Why it was raised is in `guide.ts`. Anything not listed reads well enough as it is. */
const LABELS: Record<string, string> = {
  choose_path: "path chosen",
  approve_prd: "PRD approved",
  answer: "questions answered",
  proceed: "corrected and continued",
  continue: "continued",
  reject: "rejected",
};

export const label = (key: string): string => LABELS[key] ?? key.replaceAll("_", " ");
