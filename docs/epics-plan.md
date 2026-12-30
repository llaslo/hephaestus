# Epics plan

Status: planned on 2026-12-30. All five PRs are done, the last on 2026-12-30. What is still open is listed under "Left open" at the end.

## Goal

Some briefs are big and need a PRD. Others are small and need only an epic: a parent for a handful of stories. Today every brief gets a PRD, and stories are published as separate issues with no parent.

After this work:

- **PRD path:** brief, PRD, a person approves the PRD, epics, stories.
- **Epic path:** brief, one epic, stories. No PRD.
- On GitHub an epic is an issue, and its stories are its sub-issues.

## Decided by the owner (2026-12-30)

| # | Decision |
|---|---|
| E1 | An agent suggests the path (PRD or epic) and a person confirms or switches it. Every brief stops once for this. |
| E2 | On the PRD path, an agent groups the PRD's requirements into epics. It is not one epic per requirement. |
| E3 | On the epic path there is no approval stop before stories are written. The epic and its stories are written and proposed in one go. It still stops when the brief is too vague, or a story leaves details as TBD, as requests do today. |
| E4 | On GitHub, an epic is its own proposed issue and each story is attached to it as a sub-issue. |

## Open, with my recommendation

Confirm these with the owner before the PR that needs each one. None blocks PR 1.

The owner confirmed 1, 2 and 3 as recommended on 2026-12-30, and decided 4 the other way the same day: a person can pick the path and skip the suggestion. 5 is still open.

1. **Does a person approve the grouping into epics (PRD path)?** Recommend no. The PRD is already approved, the grouping only changes how issues are organised, and a code gate checks it. Show the epics on the brief's page. Needed for PR 2.
2. **Is each requirement in exactly one epic?** Recommend yes. It keeps traceability simple: a story has one requirement, a requirement has one epic. Needed for PR 2.
3. **What does approving an epic issue on GitHub mean?** Recommend nothing: an epic is never built. It carries a `factory:epic` label, and the build workflow skips any issue with that label even if someone adds the approved label. People approve stories one at a time, as today. Needed for PR 2.
4. **Can the person pick the path on the form and skip the suggestion?** Recommended not now; the owner decided yes. As built in PR 4: the form offers "Suggest one for me" (the default), "PRD first" and "One epic", and the command line takes `--prd` or `--epic`. A brief stops for the path only when none was picked.
5. **Requests from the command line (`pnpm request "..."`)** are unchanged: no epic, not published. `pnpm request --brief` follows the new flow. Confirmed by the owner on 2026-12-30, for now.

## How it works

### The flow

```
brief submitted
  -> sizing agent suggests a path             (new agent: brief-sizer)
  -> STOP: a person confirms the path         (new decision type: path)

PRD path                                      Epic path
  analyst drafts, auditor audits (as today)     epic planner names the epic   (title, summary)
  STOP: a person approves the PRD (as today)    one child request = the brief's own text
  epic planner groups requirements into epics   triage, writer, reviewer      (as today)
  one child request per requirement (as today)
  triage, writer, reviewer (as today)

both: all child requests finished -> trace gate -> publish epic issues, then story issues as sub-issues
```

The story agents (triage, story writer, story reviewer) are not changed and keep the input they were evaluated on: one standalone request. On the PRD path that is one requirement, as today. On the epic path it is the brief's text, which is what a direct request already is today. That is why the epic path needs no new agent to split the brief: triage already splits a request into features and stops for a person when it is vague, conflicting, a security risk or out of scope.

### New agents

Both are new prompts with no baseline. Follow the repo's rule: write the eval cases and expected results before the prompt, score 95% or higher, record the result in `evals/SCORES.md`, and pin the prompt hash in `packages/core/test/personas.test.ts`. Start on Haiku; move to Sonnet only if the score needs it.

| Persona | Input | Output (`OUTPUT_NAMES` entry) | Checked by |
|---|---|---|---|
| `brief-sizer` | the brief | `sizing`: `{ path: "prd" \| "epic", reason }` | Schema only. A person confirms every time, so a wrong suggestion costs one click. |
| `epic-planner` | PRD path: the approved PRD as JSON. Epic path: the brief. | `epics`: `{ epics: [{ title, summary, requirements: ["R1", ...] }] }`. On the epic path: exactly one epic, with `requirements` empty. | A code gate (below), and evals for invention: a title or summary must not add anything the PRD or brief does not say. |

Sizing guidance for the prompt and its eval cases: an epic is one capability for one kind of user that a few stories can cover; a PRD is for several capabilities, several kinds of user, or anything with open questions about scope. A bug report or a one-line change is an epic.

### New code gate: `epicsGate`

In `packages/core/src/gates/`, returning a `GateVerdict` like the others. PRD path: at least one epic; every requirement of the approved PRD is in exactly one epic (see open question 2); no reference to a requirement that does not exist; titles are unique and within the length limit. Epic path: exactly one epic and no requirement references. A failed gate is a retry with the findings, like other steps.

### Database (migration 0007)

- New table `epics`: `id`, `request_id` (the brief), `position`, `title`, `summary`, `planner_operation_id`, `story_id` (the issue it was published as, null until then), `created_at`. Unique on (`request_id`, `position`).
- `requirements.epic_id`: nullable, set when the planner has grouped the PRD's requirements.
- `requests.epic_id`: nullable. Set on the epic path's single child request, which has no requirement. Unique where not null and `requirement_id` is null, so an epic never gets a second child.
- `requests.path`: `'prd' | 'epic'`, null until a person has confirmed it.
- `request_status`: add `writing` ("epics are planned and stories are being written"), used by both paths. It replaces `prd_approved`: the migration rebuilds the enum without it and moves any existing `prd_approved` rows to `writing`. (As built in PR 1. A value added to an enum cannot be used in the same transaction, and migrations run in one, so adding `writing` and keeping `prd_approved` could not have moved the rows.)
- `stories.kind`: `'story' | 'epic'`, default `'story'`. The `stories` table mirrors issues, and an epic is now one.

The local database was reset on 2026-12-30, so there is no real data to migrate. Write the migration to be correct anyway.

### Core (`packages/core`)

- `delivery.ts`: `startStories` handles both paths (one child per requirement, or one child for the epic). `advanceBriefs` watches `writing` instead of `prd_approved`. `briefStories` becomes `briefEpics`: each epic with its items (a requirement, or the epic's own child request), their stories, and any waiting question. Keep a requirement-level view for the trace gate.
- `epicIssue(epic, source)`: title, body (summary, the requirements it covers with their text on the PRD path, a footer saying where it came from and that nothing is built from an epic), and marker `<!-- hephaestus:epic:<epicId> -->`. `storyIssue` gains the epic's title in its footer.
- `decisions.ts`: a new payload action `choose_path` with `path`, signed and applied like the others. Applying it sets `requests.path` and queues a new run.
- `finishedStories`, `finishedStory`: also return the story's epic.

### Worker (`apps/worker`)

- `flows/intake.ts` gains three steps around what exists. Before anything else: if `path` is null, run the sizer once (keep its suggestion in the checkpoint) and stop with a `path` decision. After that, branch on `path`. PRD path: after the PRD is approved and before `startStories`, run the planner and record the epics and each requirement's `epic_id` in one transaction. Epic path: run the planner in brief mode, record the one epic, start its child request.
- `publish`: for each epic, propose the epic issue first, then its stories, then attach each story as a sub-issue. Every step must be safe to repeat: the existing rule that a failure halfway never makes a second issue applies to epics and to attaching.
- `github.ts`: `proposeIssue` takes more than one label. New `addSubIssue(repo, parent, child)`. Looked up and tried in the sandbox on 2026-12-30: it is `POST /repos/{owner}/{repo}/issues/{issue_number}/sub_issues` with the child's issue id (not its number) as `sub_issue_id`, and `GET` on the same path lists what is attached. The GitHub App can do both with the permissions it has. The documentation does not say what adding a child twice does, so `addSubIssue` lists first and adds only what is missing. A parent takes at most 100 sub-issues; nothing guards that yet, and a brief that went over would stop for a person after three failed tries.
- `approvedIssues` and `approvedIssue` skip issues labelled `factory:epic` (new config `HEPH_EPIC_LABEL`, default `factory:epic`), so an epic can never be picked up to be built.
- `request.ts` (the CLI): `--show` prints the path and the epics.
- As built in PR 3: on the epic path the brief has one request. If a person rejects that request, the brief is rejected with it and no second question is asked, because the person has already decided. (On the PRD path, a brief whose requirements were all rejected still asks, as before.) Until PR 4, the brief page shows an epic-path brief with three steps: Brief submitted, Stories written, Published.

### Web (`apps/web`)

Use the design system from PR 22: `app/globals.css` tokens and the components in `app/ui/`. No page may reload itself or disturb a form being typed in.

- **Path decision form** (`decisions/[id]`): two choices side by side, the suggested one marked "Suggested", the sizer's reason above them, one sentence each on what happens next. Reject in its own block, as on the other forms.
- **Stepper** (`briefs/[id]/steps.ts`, a pure function with unit tests): PRD path is Brief submitted, Path chosen, PRD drafted, PRD approved, Stories written, Published. Epic path is Brief submitted, Path chosen, Stories written, Published. Planning epics is quick and has no stop, so it is part of "Stories written", shown in that step's note.
- **Brief page:** the stories table is grouped by epic. PRD path: an epic heading (title, issue link once published), then its requirements and their stories. Epic path: no PRD card; an "Epic" card with the title and summary takes its place.
- **Stories list and story page:** show the epic, linked to the brief.
- **Briefs list:** show the path once chosen.
- Status words in `briefs/status.ts` for `writing`.

### Evals

- New suites `evals/cases/brief-sizer.yaml` and `evals/cases/epic-planner.yaml`, with adapters that import the real gate.
- `evals/e2e/dataset.json`: add epic-path cases and adjust the PRD-path expectation to include epics. The end-to-end runner approves the path the way it approves a PRD today.
- **Paid runs need the owner's approval with a dollar estimate first, two at a time** (the API key allows few connections). Earlier suites cost about $0.10 to $0.40 a run including the judge. Expect a few iterations per new prompt: ask for about $3 for the two new suites and about $1 for the end-to-end run, and stop to ask again if that will be exceeded.

## Pull requests

Each one leaves `main` working, has tests, and is checked in a browser where it changes a page.

| PR | Contents | Done when |
|---|---|---|
| 1 | Migration 0007, schema, `epicsGate`, `epicIssue`, `briefEpics`. No behaviour change: nothing writes epics yet. | Tests pass. Existing flows untouched. |
| 2 | Epics on the PRD path: `epic-planner` (PRD mode) with its eval suite, the planning step, publishing epic issues with stories as sub-issues, the `factory:epic` guard, the brief page grouped by epic. Every brief still takes the PRD path. | Suite at 95% or higher. Scripted tests cover: grouping recorded, gate failure retried, publish repeated after a failure makes no duplicate epic and no duplicate attachment, an epic issue is never built. In the sandbox repo, a brief ends as epic issues with story sub-issues. |
| 3 | The epic path: planner in brief mode (same suite, more cases), the single child request, publishing, the brief page without a PRD. Reached with `pnpm request --brief --epic` until PR 4. | A small brief becomes one epic issue with story sub-issues and no PRD. A vague one stops for a person as a direct request does today. |
| 4 | Choosing the path: `brief-sizer` with its eval suite, the `path` decision and its form, the stepper for both paths. Remove the `--epic` shortcut or keep it as an override (open question 4). | Suite at 95% or higher. A brief stops once for the path; either answer leads down the right flow. |
| 5 | End-to-end eval cases for both paths, stories pages showing epics, README, and the plan's status updated. | End-to-end score recorded in `evals/SCORES.md`, at or above the current 98.3%. |

## Left open

Written when PR 5 was done, 2026-12-30.

- **Open question 5 is decided** (the owner, 2026-12-30): leave it as built for now, and change it later if needed. `pnpm request "..."` makes a plain request with no epic, and it is not published. Only briefs get epics.
- **A one-epic brief is never rejected by the factory** (the owner's rule, 2026-12-30: nobody should have to start over). As built: the brief always gets its epic. If its request stops, the person can correct it and continue from there. The brief ends as rejected only when a person presses "Reject the request", and then it is not asked a second time.
- **"Suggest one for me" is the form's default** (confirmed by the owner, 2026-12-30). A brief sent without choosing a path stops once for the suggestion, which costs one click; it never goes down a path nobody chose.
- **One-story epics.** Still seen on the PRD path (see Risks). No eval case or prompt change was made for it.
- **Bug reports stay out** (decided by the owner, 2026-12-30). A bug report sent as one epic stops in triage as out of scope, every time in the end-to-end eval, and that stays. The sizer's prompt still says a bug report is small enough to be one epic; it only decides the path, and triage stops it after.
- **Terse requirements.** A requirement of one line often ends with a question to a person (details left TBD), and now and then the writer and reviewer disagree for three drafts and the request goes to a person. This is the same weakness plain requests have; a brief with several requirements meets it more often. See "End to end" in `evals/SCORES.md`.
- **The end-to-end score** is recorded in `evals/SCORES.md`. Read it there, with its failures, against the "at or above 98.3%" line in the table above.

## Risks

- **An epic issue gets built.** The build workflow picks up any issue with the approved label. The `factory:epic` guard in PR 2 must land in the same PR that first creates an epic issue, with a test.
- **Sub-issues API.** Settled in PR 2: the GitHub App can use it, so no fallback was needed.
- **One epic per requirement.** In the sandbox run of PR 2, a PRD with three requirements became three epics of one story each. Each requirement was a capability of its own, so the plan was defensible, but an epic with one story adds little. If the owner sees this often, add eval cases for it and a new prompt version.
- **Triage on a brief.** Triage was evaluated on short requests. A small brief is close to one, but meeting notes or an email are not. PR 3's end-to-end cases should include a messy small brief. If triage does badly on those, the fix is a step that restates the brief as a standalone request, which is a new prompt and needs the owner's say.
- **An extra stop on every brief** (E1). Watch whether the owner finds it tedious; open question 4 is the way out.
- **Invention in epic titles and summaries.** Nothing audits them on the epic path except the evals. Keep the output short and the rubric strict.
- **More to publish, more ways to half-finish.** Publishing now creates a parent, children and links. Each must be repeatable on its own; test a failure at every point.
