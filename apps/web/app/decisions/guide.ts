/**
 * Each reason work can stop for a person, in words for someone who has never seen how the factory works:
 * no agent names, no draft counts, no internal terms. `label` is the short reason, `happened` what went on,
 * `todo` what the person can do about it, and `action` what the button that leads to the question says.
 */
export interface Guide {
  label: string;
  happened: string;
  todo: string;
  action: string;
}

const GUIDES: Record<string, Guide> = {
  path: {
    label: "The path needs choosing",
    happened: "A brief goes one of two ways before any work starts: a PRD first for something large, or straight to one epic for something small.",
    todo: "Pick one. If you asked for a suggestion, it is shown with its reason.",
    action: "Choose the path",
  },
  clarify: {
    label: "Questions about your brief",
    happened: "The brief leaves some things open that a PRD cannot be written without.",
    todo: "Answer what you can, in a sentence or two each. Leave an answer empty if nobody knows yet: it is then listed in the PRD as an open question.",
    action: "Answer the questions",
  },
  prd_approval: {
    label: "The PRD is ready to approve",
    happened: "The PRD has been written from your brief and checked against it.",
    todo: "Read it, change anything that is wrong, and approve it. Stories are written from the version you approve.",
    action: "Review and approve the PRD",
  },
  prd_change: {
    label: "The PRD changed",
    happened: "You reworded a requirement of a PRD that was already approved. Stories are written from the PRD, so the change waits for your approval before anything is written again.",
    todo: "Check the change. You can still edit the reworded requirement, even back to what it was. Once you approve, only that requirement's stories are written again.",
    action: "Approve the changed PRD",
  },
  prd_draft_cap: {
    label: "The PRD still has problems",
    happened: "The PRD was rewritten several times and the check found problems every time. They are listed beside the PRD.",
    todo: "Fix the listed problems in the PRD yourself, then approve it.",
    action: "Fix and approve the PRD",
  },
  untraced: {
    label: "Some requirements have no story",
    happened: "Stories were written for some of the requirements. The others were rejected along the way, so they have none.",
    todo: "Publish the stories that exist without them, or reject the brief.",
    action: "Decide whether to publish",
  },
  publish: {
    label: "Ready to publish",
    happened: "The stories are written and checked. Nothing has been sent anywhere yet.",
    todo: "Look at what will be created and where, and at anything that is left out. Publish it, or reject the brief if it should not go out.",
    action: "Review and publish",
  },
  no_stories: {
    label: "Nothing to publish",
    happened: "None of the requirements ended up with a story, so there is nothing to publish.",
    todo: "Reject the brief. If the work is still wanted, submit it again with what was missing.",
    action: "See why nothing can be published",
  },
  vague: {
    label: "Too vague to build",
    happened: "The request does not say clearly what should be built, or gives no way to check that it works.",
    todo: "Rewrite it below so it says who can do what, and what happens as a result. A good test: would two people who read it build the same thing?",
    action: "Make the request clearer",
  },
  conflict: {
    label: "Rules contradict each other",
    happened: "Two or more things the request says cannot all be true at once.",
    todo: "Rewrite it below with the rule the business wants, and take the other one out.",
    action: "Settle the contradiction",
  },
  security: {
    label: "A security or privacy risk",
    happened: "Built as written, this would weaken security or expose personal data.",
    todo: "Usually the right answer is to reject it. If it must be built, rewrite it below with the safeguards it needs.",
    action: "Decide about the risk",
  },
  "out-of-scope": {
    label: "Not a request for something new",
    happened: "This reads as a bug report or a question, not as something new to build. Stories are only written for new behaviour.",
    todo: "Rewrite it below as what should be built, or reject it and handle it somewhere else.",
    action: "Reword or reject it",
  },
  judgment: {
    label: "A decision only you can make",
    happened: "While the story was checked, a choice came up that the request does not settle. It is not something to guess at.",
    todo: "What was found is listed on this page. Correct the request or the story below so that the choice is made.",
    action: "Make the decision",
  },
  open_questions: {
    label: "Details are missing",
    happened: "The stories are written, but they mark some details as TBD because the request did not give them.",
    todo: "Give the missing details below. You can add them to the request, or fill them into the stories yourself.",
    action: "Fill in the details",
  },
  draft_cap: {
    label: "The story could not be finished",
    happened: "The story was written several times and the check found problems every time. That usually means the request is missing something.",
    todo: "What was found is listed on this page. Add what is missing to the request below, or write the story yourself.",
    action: "Add what is missing",
  },
  escalation_cap: {
    label: "The agents could not finish",
    happened: "The agents could not produce a usable result for this, even after trying a stronger model.",
    todo: "Try again, or reword it so there is less to get wrong.",
    action: "Decide how to continue",
  },
  runtime_failure: {
    label: "The AI service kept failing",
    happened: "The AI service kept failing, so the work paused. Nothing is wrong with what you wrote.",
    todo: "Try again. If it keeps happening, whoever runs Hephaestus needs to look at it.",
    action: "Try again",
  },
  budget: {
    label: "Spending limit reached",
    happened: "The next step could cost more than the limit for one piece of work, so the work paused before spending it.",
    todo: "Continue with a fresh limit, or make the request smaller.",
    action: "Decide whether to continue",
  },
  internal_error: {
    label: "Hephaestus kept failing",
    happened: "Hephaestus itself kept failing on this, so the work paused. Nothing is wrong with what you wrote.",
    todo: "Try again. If it keeps happening, the worker's log says why.",
    action: "Try again",
  },
};

const UNKNOWN = (type: string): Guide => ({
  label: type.replaceAll("_", " "),
  happened: "The work stopped and needs a person before it can go on.",
  todo: "Read the question and answer it.",
  action: "Answer the question",
});

export const guide = (type: string): Guide => GUIDES[type] ?? UNKNOWN(type);

/** How long ago, in the largest unit that fits: "just now", "5 minutes", "3 hours", "2 days". */
export function ago(from: Date, now: number = Date.now()): string {
  const minutes = Math.floor((now - from.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return minutes === 1 ? "1 minute" : `${minutes} minutes`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "1 hour" : `${hours} hours`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}
