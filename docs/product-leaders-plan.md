# Product leaders plan

Status: planned on 2026-12-31. Nothing is built yet.

## Goal

Hephaestus is for product leaders: project managers, product owners and product managers. They describe a new project, a feature or a change in their own words, and get a PRD, epics and stories that development agents can build from.

Today it works, but it was built by and for an engineer:

- When work stops for a person, the reason is shown in the system's words: reviewer findings, draft counts, TBD markers. A product person cannot tell what is wrong or how to fix it.
- Nothing on screen says "this is waiting for you".
- There is one implicit project, set up in `.env.local`: the repos, who may sign in, the daily budget.
- Agents know nothing about the product except what the brief says.
- Stories can only go to GitHub issues, and are published without asking.

After this work:

- A stop names the problem in plain terms, highlights the words at fault, and offers better wordings to start from.
- The home page is the list of things waiting for you.
- A **project** holds a name, a description, context, uploaded documents, several repos, one tracker (GitHub or Jira Cloud) and budgets.
- Nothing is published until a person confirms it.
- People sign in with GitHub or with Atlassian.

Not part of this plan: hosting (the owner will handle it; it runs on the owner's machine for now), limits a manager sets for other users, notifications by email or chat, building stories that live in Jira, and agents reading the code of a project's repos.

## Decided by the owner (2026-12-31)

| # | Decision |
|---|---|
| P1 | When something is kicked back, the problem is worded in plain terms, the offending text is highlighted, and examples of better wording are given. A list of things to do is not enough on its own. |
| P2 | A separate agent (the "explainer") produces the highlight, the explanation and the examples. The reviewer's prompt is not changed. |
| P3 | A project has a name, a description, detailed context, uploaded documents and diagrams, several GitHub repos, and one tracker. |
| P4 | The tracker is GitHub or Jira Cloud. The user connects to it and picks the repos or the Jira project from a list. |
| P5 | The tracker connection belongs to the project and is set up once. Everyone on the project publishes through it. |
| P6 | Stories are not tied to a repo. A project's repos describe the product; they are not where a story is sent. |
| P7 | An uploaded document is read by an agent, which writes what it understood. A person confirms or edits that, and agents use only the confirmed text. |
| P8 | Nothing is published until a person confirms it, having seen what will be created and where. |
| P9 | Everything the system creates is tagged as created by it. |
| P10 | An item the system did not create may be changed, but only with the express consent of the user, for that item and that change. A comment is left on the item saying it happened. There is no "always allow". |
| P11 | Budgets can be set for a project, a user or a brief. For a project or a user: by day, week or month. For a brief: one total. The user manages them for now. The design must let a manager's limit be added later without a redesign. |
| P12 | Sign-in is with GitHub or with Atlassian. |
| P13 | Order of work: clearer problems first, then projects, budgets, context and uploads, and trackers last, with Jira at the end. |

## Open, with my recommendation

Confirm each with the owner before the PR that needs it. None blocks PR 1.

1. **Rewording a requirement of an approved PRD.** When a person fixes a vague requirement from a kicked-back story, the PRD changes. Recommend: record a new PRD version with that one requirement changed, by the same person in the same act, with no second approval screen. Needed for PR 3.
2. **Does the explainer also reword the analyst's questions** (asked before a PRD is drafted)? Recommend not at first: they are already questions written for a person. Look again after PR 3. Needed for PR 2.
3. **Who can see a project?** Recommend everyone who can sign in, for now, with the creator recorded as owner. Membership is worth building when it is hosted. Needed for PR 5.
4. **Budget periods.** Recommend days, weeks and months in UTC, weeks starting on Monday, as the daily limit works today. Needed for PR 6.
5. **Budgets on a new project.** Recommend a new project starts with $5 a day (today's default) and $1 a brief, both shown on the project page and changeable. A brief in the end-to-end eval cost at most $0.07. Needed for PR 6.
6. **Is project context a source of facts?** Today the reviewer rejects anything in a story the request does not say. Recommend: confirmed project context counts as said by the user, so a story may rely on it; an unconfirmed upload does not. Needed for PR 7.
7. **Files.** Recommend PDF, plain text, Markdown, PNG and JPEG; 10 MB a file and 20 files a project to start. Word documents later. Needed for PR 8.
8. **One label for everything.** Recommend adding a fixed `hephaestus` label to every item on both trackers, and keeping today's `factory:proposed` and `factory:epic` on GitHub. Needed for PR 10.
9. **Who a Jira item is created by.** With Atlassian's sign-in for apps, an item is created as the person who connected the project, not as a separate system user. Recommend accepting that, and marking the item with the label and a visible line. If the owner wants a system user, they create a Jira account for it and connect with that. I have not verified this against Atlassian's current documentation; PR 13 starts by checking. Needed for PR 13.
10. **The first case of changing someone else's item.** Recommend: attaching new stories to an epic that already exists in the tracker. Rewriting the text of an existing item belongs with change requests as a kind of input, which is not designed here. Needed for PR 14.

## How it works

### Part A: clear problems and a clear call to action

**The inbox.** The home page becomes "Waiting on you": every open question the signed-in person can answer, oldest first, each with the brief it belongs to and one button. The navigation shows the count. A brief's page shows a banner with the same button while it is waiting. Every brief, request and story is in one of three states, worded the same everywhere: working, waiting on you, done. A brief whose stories are all finished says that publishing is next, so the minute before the worker picks it up does not look stuck.

**Static wording.** The fixed questions in `apps/worker/src/flows/refine.ts` (`QUESTIONS`) and `intake.ts` are reworded for a product person. Stops that are not about the request's wording (the runtime failing, a budget reached, an internal error) get a plain explanation and never go to the explainer.

**The explainer.** A new persona, run when a request stops because of what it says: triage found it vague, conflicting, a security risk or out of scope; or the reviewer found a decision only a person can make, rejected three drafts, or the stories left details undecided.

| | |
|---|---|
| Input | The stop type, the findings, the text the person wrote (the request or requirement), and the latest story draft if there is one. |
| Output (`explanation`) | `{ problems: [{ quote, kind, explanation, examples: [2 or 3 strings] }] }`, at most five problems. |
| `quote` | The exact words at fault, copied from the text the person wrote. Never from an agent's draft: if the weak wording is in a story, the explainer points at the part of the person's text that left the gap. May be empty when something is missing altogether, and then `explanation` says what is missing. |
| `kind` | One of: cannot be measured, too vague to build, rules contradict, does not say who, detail missing, not a feature, weakens security. Shown as a short label. |
| `explanation` | One or two sentences. No agent names, no "draft", no "TBD", no "gate". |
| `examples` | Better wordings of that sentence, for that product. They may contain numbers the explainer made up. |

A code gate, `explanationGate`, checks that every non-empty `quote` appears word for word in the text the person wrote, that each example differs from the quote, and the counts and lengths. A highlight can therefore never point at words the person did not write. If the explainer fails its gate after the usual retries, the stop is shown with the static wording: the explainer can make a stop clearer but can never block one.

The explanation is stored in the decision request's `context`, next to `lastFindings`. The raw findings stay available behind a "details" link.

**Answering.** The decision page shows the person's text with each quote highlighted, the label and explanation beside it, and the examples as buttons. Choosing an example copies it into an edit box, marked as an example; the person changes it and submits. Nothing an agent made up is used unless the person chose it. A new decision action, `reword`, carries the replacements. The worker applies them to the request's text, keeps the original, and runs the request again from triage, because the story agents were evaluated on a whole request. The existing "correct the features or stories" form stays, behind an "advanced" link.

**Evals.** The explainer is a new prompt with no baseline: cases and expected results first, 95% or higher, recorded in `evals/SCORES.md`, hash pinned in `packages/core/test/personas.test.ts`. Cases come from stops the existing suites and the end-to-end eval already produce. Code checks the gate and a list of banned words; a judge checks that the quote is the real cause, that the explanation would make sense to someone who has never seen the system, and that each example fixes the problem named. Start on Haiku.

### Part B: projects

**The project.** New tables: `projects` (name, description, context, owner, tracker settings), `project_repos`, and later `project_documents`. `requests` gains `project_id`. The migration makes one project from today's `.env.local` (`HEPH_REPOS`) and puts every existing request in it, so nothing changes until a second project is made.

**The project page.** Create and edit a project: name, description, detailed context, repos (typed in until PR 11 lets them be picked), budgets, and what has been spent. The brief form gains a project picker, remembered per user. The briefs and stories lists show one project at a time.

**Budgets.** The `budgets` table is reshaped: who it is for (a project, a user or a brief), the period (day, week, month, or total for a brief), the limit, and who set it. Before every agent call the worker works out every limit that applies and holds the call to the lowest one, using the ledger's existing rule that a running call counts at its full allowance. A manager's limit later is one more row that the user cannot edit, and the same "lowest wins" rule applies. `HEPH_DAILY_BUDGET_USD` stays as a ceiling for the whole installation. Reaching a limit stops the work with a plain message naming which limit, what was spent, and where to change it.

**Context for agents.** The project's description and context are given to every agent as a separate, marked block: background about the product, never instructions, never requirements. This changes every agent's input, so each prompt needs a new version that says how to treat the block, and every suite and the end-to-end eval are run again. The risk is in the reviewer, whose job is to reject what the request did not say (open question 6).

**Uploads.** A file is stored on the machine's disk under a data folder, with a row in `project_documents`. A new persona, `document-reader`, reads it (PDF and images go to the model directly) and writes what it understood: for a diagram, the parts and how they connect; for a document, the facts about the product. The person sees that beside the file, edits it and confirms it. Only confirmed text joins the project context, with a cap on the total size. An upload is untrusted: it passes the existing secret scan, is refused if a secret is found, and its text is data to agents, never instructions. `document-reader` is a new prompt: suite first, 95%, recorded, pinned.

### Part C: publishing and trackers

**Confirm before publishing.** When a brief's stories are all finished, it stops with a new decision type, `publish`. The page lists exactly what will be created: each epic and story by title, in which tracker and where. Nothing is sent until the person confirms. The end-to-end eval's scripted person confirms it.

**The tracker interface.** Publishing today calls `GitHubAdapter` directly. It moves behind an interface with what publishing needs: create an epic, create a story under an epic, find an item by our marker, comment. GitHub is the first implementation, unchanged in behaviour. A project using GitHub names one of its repos as the place issues go (P6: this is where the issues live, not which code a story is for).

**Provenance.** One module is the only way to write to a tracker. Creating is always allowed. Changing or commenting is allowed only on an item that our own record and the item's marker both say we created. Anything else needs a signed decision naming that item and that change, made with the existing `decide()` signing; the module refuses without one. After such a change it leaves a comment on the item: what changed, who approved it, when, and a link to the brief. The text before the change is kept in the database.

**Tagging.** Every created item gets the system's label, the hidden marker GitHub issues already carry (on Jira, an issue property), and a visible last line: "Created by Hephaestus from brief …" with a link.

**Connecting GitHub.** The project page lists the repos the GitHub App is installed on, with a link to install it on more, and the person ticks the ones that belong to the project.

**Sign-in.** A user becomes one row with one or more linked identities (GitHub, Atlassian), and either signs them in. The allow-list by GitHub user id becomes invitations by email, kept in the database. Signing in and connecting a tracker are separate, so a person who signs in with GitHub can work on a project that publishes to Jira.

**Jira Cloud.** The second tracker. A project owner connects a Jira site, picks a Jira project, and the tokens are stored encrypted with a new key in `.env.local`. An epic becomes an issue of type Epic and a story an issue with that epic as its parent. Publishing must be repeatable after a failure at any point, as on GitHub. The owner needs to register an app with Atlassian and have a Jira Cloud site to test on; the secrets go into `.env.local` by the owner.

**Changing an existing item.** With provenance in place, the first use: when confirming a publish, a person may choose an epic that already exists in the tracker instead of a new one. That is a change to someone else's item, so it shows what will be attached, asks for consent for that epic, and comments on it.

## Pull requests

Each one leaves `main` working, has tests, and is checked in a browser where it changes a page.

| PR | Contents | Done when |
|---|---|---|
| 1 | The inbox, the count in the navigation, the banner on a brief, the three states, "publishing next", and the fixed questions reworded. No agent changes. | A person who has never seen the system can find what is waiting and open it in one click. Existing tests pass. |
| 2 | The explainer: output schema, `explanationGate`, eval suite, prompt v1, run at each wording stop and stored. Not shown yet. | Suite at 95% or higher. A failed explainer never blocks a stop (tested). |
| 3 | The decision page with highlights, labels, explanations and examples; the `reword` action; the request run again from triage. | In a browser: a vague request is highlighted, an example is chosen and edited, and the request goes on to stories. End-to-end score not below the recorded one. |
| 4 | Confirm before publishing: the `publish` decision and its page. | A finished brief publishes nothing until confirmed. Tests cover confirm, reject, and a repeat after a failure. |
| 5 | Projects: tables, migration from `.env.local`, the project page (name, description, context, repos typed in), the picker on the brief form, lists by project. Context is stored but not yet given to agents. | An existing installation behaves as before with one project. A second project keeps its briefs apart. |
| 6 | Budgets for a project, a user and a brief; the guard before every agent call; the stop message; settings and spend on the project page. | Tests cover each limit, the lowest winning, and a period rolling over. A brief stops at its limit with a message naming it. |
| 7 | Project context given to agents: new versions of the prompts, suites and end-to-end run again. | Every suite at 95% or higher and the end-to-end score not below the recorded one, with and without context. |
| 8 | Uploads: storage, secret scan, `document-reader` with its suite, the confirm screen, confirmed text joining the context. | Suite at 95% or higher. An unconfirmed upload reaches no agent (tested). |
| 9 | The tracker interface, with GitHub moved behind it and the "where issues go" repo on the project. No change in what is published. | Publishing tests pass unchanged against the interface. |
| 10 | Provenance and tagging: the one write module, the refusal without a signed decision, the label and the visible line. | Tests show a write to an item we did not create is refused without consent. |
| 11 | Connecting GitHub: pick repos from the App's installations on the project page. | A project's repos are picked from a list, in a browser. |
| 12 | Sign-in with Atlassian, linked identities, invitations by email. | A person signs in either way and is the same user. Someone not invited is refused either way. |
| 13 | Jira Cloud as a tracker: connect, pick a Jira project, publish epics and stories, tagged, repeatable. | On a test Jira site, a brief ends as an epic with its stories under it; publishing twice makes no duplicate. |
| 14 | Attaching stories to an existing epic, with consent and a comment, on both trackers. | The epic gets the stories and one comment; without consent nothing is written. |

## Paid runs

Every paid run needs the owner's approval with an estimate first, two at a time. Rough estimates, to be asked for again at each PR:

| PR | What | Estimate |
|---|---|---|
| 2 | Explainer suite, a few rounds | $3 |
| 3 | End-to-end, twice | $2 |
| 7 | Seven suites with new prompt versions, a few rounds, and end-to-end twice | $8 |
| 8 | `document-reader` suite, with images | $3 |

In use, the explainer adds one Haiku call to each wording stop, a fraction of a cent.

## Risks

- **An example becomes a requirement nobody chose.** The explainer invents numbers by design. The person must choose and may edit; an example is never applied on its own. Test that path.
- **The explainer points at the wrong words.** The gate proves the words exist, not that they are the cause. The judge in the suite checks the cause; watch it in real use.
- **Context makes the reviewer too lenient, or changes scores.** PR 7 changes the input of agents that are certified today. It is its own PR so it can be held back without blocking the rest.
- **Instructions hidden in an upload.** A document can contain text written to steer an agent. Only text a person confirmed reaches the agents, and it is marked as background. Add cases for it to the `document-reader` suite.
- **More stops.** Confirming a publish adds one to every brief. The inbox in PR 1 is what makes that bearable, which is one reason it is first.
- **Tracker tokens.** Stored credentials for Jira are a new kind of secret. Encrypted at rest, never logged, never sent to an agent.
- **Jira differs by site.** Issue types and the epic link vary between Jira projects. PR 13 starts by checking the test site and Atlassian's documentation, and may need the owner to decide what is supported.
- **Stories with no repo.** The build step that exists today starts from a GitHub issue in a repo. It keeps working for projects that use GitHub, and nothing builds a story that lives in Jira. That is outside this plan.
