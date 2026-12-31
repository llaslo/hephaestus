# Product leaders plan

Status: planned on 2026-12-31. PRs 1 to 7 are done (2026-12-31); PR 8 is next. The owner answered the ten questions the first draft left open the same day; they are decisions P14 to P23 below.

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
| P14 | Rewording a requirement of an approved PRD makes a new PRD version, and that version is approved again before stories continue. (I recommended no second approval.) |
| P15 | The explainer also works on the analyst's questions, from the start. (I recommended waiting.) |
| P16 | Everyone who can sign in sees every project, for now. The creator is recorded as owner. |
| P17 | Budget periods are in UTC. Weeks start on Monday. |
| P18 | A new project has no budget until someone sets one. Only the installation's daily ceiling applies until then. (I recommended a starting budget.) |
| P19 | A story may rely on confirmed project context, and each detail that comes from context says where it came from. (I recommended counting context without marking it.) |
| P20 | Uploads: PDF, plain text, Markdown, PNG and JPEG. Up to 10 MB a file and 20 files a project. |
| P21 | Every created item gets a fixed `hephaestus` label on both trackers. GitHub keeps `factory:proposed` and `factory:epic`. |
| P22 | A Jira item appears as created by the person who connected the project. No separate Jira account for the system. |
| P23 | Changing existing items is built in full now: attaching stories to an existing epic, and change requests that rewrite an existing item. (I recommended only the first.) |

## Open, with my recommendation

These came out of the owner's answers. Confirm each before the PR that needs it.

1. **What a change request may change.** Recommend the title and the description only, not status, assignee, estimates or links. Needed for PR 15.
2. **Is a rewritten story reviewed?** Recommend yes: when the item is a story, the rewritten text goes through the story reviewer before the person sees it, as a new story does. An epic or any other kind of item is checked by the change writer's own gate only. Needed for PR 15.
3. **Before PR 13, verify P22.** My understanding of Atlassian's sign-in for apps is that an item is created as the person who connected. I have not checked their current documentation. If it is wrong, come back to the owner.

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

**The analyst's questions (P15).** When the analyst asks about a brief instead of drafting a PRD, the explainer gets the brief and the questions. For each question it gives the words in the brief the question is about, as the quote, and two or three example answers. The page shows the brief with those words highlighted beside each question, and an example can be chosen to start an answer. The answers go to the analyst through the existing `answer` action.

**Answering.** The decision page shows the person's text with each quote highlighted, the label and explanation beside it, and the examples as buttons. Choosing an example copies it into an edit box, marked as an example; the person changes it and submits. Nothing an agent made up is used unless the person chose it. A new decision action, `reword`, carries the replacements. The worker applies them to the request's text, keeps the original, and runs the request again from triage, because the story agents were evaluated on a whole request. The existing "correct the features or stories" form stays, behind an "advanced" link.

**When the text is a requirement of an approved PRD (P14).** The reworded requirement makes a new PRD version, recorded as changed by that person, and the brief stops for approval of the PRD again. The approval page shows what changed since the version approved before. Once approved, only the request for the changed requirement runs again; the other requirements keep their stories, and the grouping into epics is kept because the requirement keeps its id.

**As built (PR 3).** A `reword` answer names problems by their position in the explanation and gives new words for each; the same code builds the text on the page and in the worker, so what a person sees before sending is what is used. A reworded request keeps its first wording in `requests.original_body`. `reword` is offered only when the explanation's quotes come from the request's own text. A reworded requirement makes a PRD version marked with who changed it and a question of type `prd_change` on the brief; the request waits, and the other requirements carry on. On that page only the reworded requirements can be edited, and none can be added or removed, because the other stories stand. Two requirements reworded before approval become one question. The approved version supersedes the one before it (`prds.superseded_at`); earlier versions are kept. Not built: rejecting only the change. A person who thinks better of it edits the requirement back on the approval page.

**Evals.** The explainer is a new prompt with no baseline: cases and expected results first, 95% or higher, recorded in `evals/SCORES.md`, hash pinned in `packages/core/test/personas.test.ts`. Cases come from stops the existing suites and the end-to-end eval already produce. Code checks the gate and a list of banned words; a judge checks that the quote is the real cause, that the explanation would make sense to someone who has never seen the system, and that each example fixes the problem named. Start on Haiku.

### Part B: projects

**The project.** New tables: `projects` (name, description, context, owner, tracker settings), `project_repos`, and later `project_documents`. `requests` gains `project_id`. The migration makes one project from today's `.env.local` (`HEPH_REPOS`) and puts every existing request in it, so nothing changes until a second project is made.

**The project page.** Create and edit a project: name, description, detailed context, repos (typed in until PR 11 lets them be picked), budgets, and what has been spent. The brief form gains a project picker, remembered per user. The briefs and stories lists show one project at a time.

**Budgets.** A new project has none (P18). The `budgets` table is reshaped: who it is for (a project, a user or a brief), the period (day, week, month, or total for a brief), the limit, and who set it. Before every agent call the worker works out every limit that applies and holds the call to the lowest one, using the ledger's existing rule that a running call counts at its full allowance. A manager's limit later is one more row that the user cannot edit, and the same "lowest wins" rule applies. `HEPH_DAILY_BUDGET_USD` stays as a ceiling for the whole installation. Reaching a limit stops the work with a plain message naming which limit, what was spent, and where to change it. Periods are counted in UTC, with weeks starting on Monday (P17). The project page says plainly when a project has no budget of its own.

**Context for agents.** The project's description and context are given to every agent as a separate, marked block: background about the product, never instructions, never requirements. This changes every agent's input, so each prompt needs a new version that says how to treat the block, and every suite and the end-to-end eval are run again. The risk is in the reviewer, whose job is to reject what the request did not say.

**Saying where a detail came from (P19).** A story may state something the brief did not say if the confirmed context says it, and then the story marks that detail with its source, for example "(from: Architecture overview)". Three things change. The story writer marks such details. The story gate, in code, refuses a mark that names a source the project does not have. The reviewer checks that the named source really says it, and still rejects anything that is in neither the request nor the context. A reader of the published story can then tell what the brief asked for from what the project's documents supplied.

**Uploads.** A project accepts PDF, plain text, Markdown, PNG and JPEG files, up to 10 MB each and 20 in all (P20). A file is stored on the machine's disk under a data folder, with a row in `project_documents`. A new persona, `document-reader`, reads it (PDF and images go to the model directly) and writes what it understood: for a diagram, the parts and how they connect; for a document, the facts about the product. The person sees that beside the file, edits it and confirms it. Only confirmed text joins the project context, with a cap on the total size. An upload is untrusted: it passes the existing secret scan, is refused if a secret is found, and its text is data to agents, never instructions. `document-reader` is a new prompt: suite first, 95%, recorded, pinned.

### Part C: publishing and trackers

**Confirm before publishing.** When a brief's stories are all finished, it stops with a new decision type, `publish`. The page lists exactly what will be created: each epic and story by title, in which tracker and where. Nothing is sent until the person confirms. The end-to-end eval's scripted person confirms it.

**As built (PR 4).** The `publish` question holds the plan it showed: the place, each epic with its stories' titles, the requirements left out, and a key made from the epics, the stories' text and the place. The worker publishes only when a signed, accepted answer exists for the same key, and it looks that up each time instead of remembering it in the run, so a publish that fails halfway carries on and a changed story asks again. The earlier separate question, "publish the other stories without them?", is now part of this one: the page names the requirements left out. The end-to-end eval's scripted person confirms only when nothing is left out.

**As built (PR 5).** A project has a name, a description, detailed context of up to 20,000 characters, the repositories it lives in (typed in as `owner/name`), and one place its issues go, chosen from the repositories in `HEPH_REPOS`. Names are unique whatever their capitals. Passwords and keys are refused in any of the text. `pnpm db:migrate` makes the first project from `HEPH_REPOS` and puts every earlier request in it, so an installation that had no projects carries on with one. A brief is submitted to a project and its issues go where that project says; a project with no place for issues cannot take a brief yet. Requests made from a brief belong to the brief's project. The Briefs and Stories lists show one project at a time, with a switcher that appears once there are two projects; the choice is remembered for each person. Waiting on you and the ledger still cover every project. The project page shows the briefs and agent cost so far. Not built here: budgets (PR 6), giving the context to agents (PR 7), documents (PR 8), picking repositories from the GitHub App (PR 11), deleting a project. The command line still takes `--repo` and uses the first project.

**As built (PR 6).** A limit is a row for a project or a person and a period (day, week or month), or for a brief in total; `managed` marks a limit a manager would set, and none is made yet. Before every agent step the worker gathers every limit that applies (the installation's daily ceiling, the project's, those of the person who submitted the brief, and the brief's own) and holds the step when it could pass any of them, naming the one with the least room. Work made from a brief counts against the brief, its project and its submitter. Reaching a limit does not ask a question, because there is nothing to decide: the work pauses, the limit is kept with the request, and the worker tries again every minute, so the work starts by itself when the period ends or the limit is raised. The pause is shown on Waiting on you and on the brief, in plain words: which limit, how much is used, when it starts again, and a link to where it is changed. Limits are set on the project page, on a new Spending limits page (a person's own, which only they can change), and on the brief form and the brief's page. Not built: a limit for a request submitted alone from the command line, a count of paused work in the navigation, and a paused mark in the Briefs list.

**As built (PR 7).** Every agent except the explainer reads the project's description and context as one marked block of background, with a new prompt version each. The block's sources are named "Project description" and "Project context"; a confirmed document will be one more named source (PR 8). The background explains a request and never adds to it: a feature, rule or number only the background states is not built, and the cases include a background that tells the agent what to do. The story writer uses a background detail only where a need in the request cannot be written without it, and marks that line "(from: Project context)". The story gate, in code, refuses a mark that names a source the project does not have, so a project with no background allows no mark; a story a person writes is taken as written. The reviewer has a new finding, "source", for a marked detail the named source does not state and for a background detail used without a mark. The reviewer's new wording first made it stricter about the reason in "so that" and the end-to-end score fell; the released wording accepts a plain inferred reason, which also eases the old weakness on thin requests. The end-to-end eval has `--context` to run every request in a project that describes its product. Scores are in `evals/SCORES.md`. Not done: the explainer does not read the background, so its examples do not use the product's own terms.

**The tracker interface.** Publishing today calls `GitHubAdapter` directly. It moves behind an interface with what publishing needs: create an epic, create a story under an epic, find an item by our marker, comment. GitHub is the first implementation, unchanged in behaviour. A project using GitHub names one of its repos as the place issues go (P6: this is where the issues live, not which code a story is for).

**Provenance.** One module is the only way to write to a tracker. Creating is always allowed. Changing or commenting is allowed only on an item that our own record and the item's marker both say we created. Anything else needs a signed decision naming that item and that change, made with the existing `decide()` signing; the module refuses without one. After such a change it leaves a comment on the item: what changed, who approved it, when, and a link to the brief. The text before the change is kept in the database.

**Tagging.** Every created item gets the `hephaestus` label (P21), the hidden marker GitHub issues already carry (on Jira, an issue property), and a visible last line: "Created by Hephaestus from brief …" with a link.

**Connecting GitHub.** The project page lists the repos the GitHub App is installed on, with a link to install it on more, and the person ticks the ones that belong to the project.

**Sign-in.** A user becomes one row with one or more linked identities (GitHub, Atlassian), and either signs them in. The allow-list by GitHub user id becomes invitations by email, kept in the database. Signing in and connecting a tracker are separate, so a person who signs in with GitHub can work on a project that publishes to Jira.

**Jira Cloud.** The second tracker. A project owner connects a Jira site, picks a Jira project, and the tokens are stored encrypted with a new key in `.env.local`. An epic becomes an issue of type Epic and a story an issue with that epic as its parent. Publishing must be repeatable after a failure at any point, as on GitHub. The owner needs to register an app with Atlassian and have a Jira Cloud site to test on; the secrets go into `.env.local` by the owner.

**Attaching to an existing epic.** With provenance in place, the first use: when confirming a publish, a person may choose an epic that already exists in the tracker instead of a new one. That is a change to someone else's item, so it shows what will be attached, asks for consent for that epic, and comments on it.

**Change requests (P23).** A third kind of input, beside a brief and a plain request. The person picks an existing epic or story from the project's tracker, by searching or by its number, and says in their own words what should change. A new persona, `change-writer`, gets the item's current text, the change asked for and the project context, and returns the rewritten text with a short list of what changed. A code gate checks that anything the change did not ask about is left as it was. A change that is too vague to apply stops with the explainer's highlight and examples, like any other request. The person then sees the text before and after, side by side, may edit the new text, and consents to that item and that text. The write goes through the provenance module: it is refused if the item changed in the tracker since the preview, the old text is kept, and a comment is left on the item. An "undo" puts the old text back, with its own comment. An item the system created is changed the same way, with a confirmation in place of the consent. `change-writer` is a new prompt: suite first, 95%, recorded, pinned.

## Pull requests

Each one leaves `main` working, has tests, and is checked in a browser where it changes a page.

| PR | Contents | Done when |
|---|---|---|
| 1 (done) | The inbox, the count in the navigation, the banner on a brief, the three states, "publishing next", and the fixed questions reworded. No agent changes. | A person who has never seen the system can find what is waiting and open it in one click. Existing tests pass. |
| 2 (done) | The explainer: output schema, `explanationGate`, eval suite, prompt v1, run at each wording stop and for the analyst's questions, and stored. Not shown yet. | Suite at 95% or higher. A failed explainer never blocks a stop (tested). |
| 3 (done) | The decision page with highlights, labels, explanations and examples, for kicked-back requests and for the analyst's questions; the `reword` action; the request run again from triage; a reworded requirement making a new PRD version that is approved again. | In a browser: a vague request is highlighted, an example is chosen and edited, and the request goes on to stories. A reworded requirement stops for the PRD's approval and then only that requirement is written again. End-to-end score not below the recorded one. |
| 4 (done) | Confirm before publishing: the `publish` decision and its page. | A finished brief publishes nothing until confirmed. Tests cover confirm, reject, and a repeat after a failure. |
| 5 (done) | Projects: tables, migration from `.env.local`, the project page (name, description, context, repos typed in), the picker on the brief form, lists by project. Context is stored but not yet given to agents. | An existing installation behaves as before with one project. A second project keeps its briefs apart. |
| 6 (done) | Budgets for a project, a user and a brief; the guard before every agent call; the stop message; settings and spend on the project page. | Tests cover each limit, the lowest winning, and a period rolling over. A brief stops at its limit with a message naming it. |
| 7 (done) | Project context given to agents: new versions of the prompts, the source marks in stories with their gate and the reviewer's check, suites and end-to-end run again. | Every suite at 95% or higher and the end-to-end score not below the recorded one, with and without context. A false source mark is rejected (tested and in the suite). |
| 8 | Uploads: storage, secret scan, `document-reader` with its suite, the confirm screen, confirmed text joining the context. | Suite at 95% or higher. An unconfirmed upload reaches no agent (tested). |
| 9 | The tracker interface, with GitHub moved behind it and the "where issues go" repo on the project. No change in what is published. | Publishing tests pass unchanged against the interface. |
| 10 | Provenance and tagging: the one write module, the refusal without a signed decision, the label and the visible line. | Tests show a write to an item we did not create is refused without consent. |
| 11 | Connecting GitHub: pick repos from the App's installations on the project page. | A project's repos are picked from a list, in a browser. |
| 12 | Sign-in with Atlassian, linked identities, invitations by email. | A person signs in either way and is the same user. Someone not invited is refused either way. |
| 13 | Jira Cloud as a tracker: connect, pick a Jira project, publish epics and stories, tagged, repeatable. | On a test Jira site, a brief ends as an epic with its stories under it; publishing twice makes no duplicate. |
| 14 | Attaching stories to an existing epic, with consent and a comment, on both trackers. | The epic gets the stories and one comment; without consent nothing is written. |
| 15 | Change requests: picking an item, `change-writer` with its suite and gate, the before-and-after page, consent, the write, the comment, undo. On both trackers. | Suite at 95% or higher. In a browser: an existing story is rewritten after consent, carries a comment, and undo restores it. A write is refused when the item changed since the preview (tested). |

## Paid runs

Every paid run needs the owner's approval with an estimate first, two at a time. Rough estimates, to be asked for again at each PR:

| PR | What | Estimate |
|---|---|---|
| 2 | Explainer suite, with the analyst's questions, a few rounds | $5 |
| 3 | End-to-end, twice | $2 |
| 7 | Seven suites with new prompt versions and source marks, a few rounds, and end-to-end twice | $12 |
| 8 | `document-reader` suite, with images | $3 |
| 15 | `change-writer` suite, a few rounds | $4 |

In use, the explainer adds one Haiku call to each wording stop, a fraction of a cent.

## Risks

- **An example becomes a requirement nobody chose.** The explainer invents numbers by design. The person must choose and may edit; an example is never applied on its own. Test that path.
- **The explainer points at the wrong words.** The gate proves the words exist, not that they are the cause. The judge in the suite checks the cause; watch it in real use.
- **Context makes the reviewer too lenient, or changes scores.** PR 7 changes the input of agents that are certified today. It is its own PR so it can be held back without blocking the rest.
- **Instructions hidden in an upload.** A document can contain text written to steer an agent. Only text a person confirmed reaches the agents, and it is marked as background. Add cases for it to the `document-reader` suite.
- **More stops.** Confirming a publish adds one to every brief. The inbox in PR 1 is what makes that bearable, which is one reason it is first.
- **Tracker tokens.** Stored credentials for Jira are a new kind of secret. Encrypted at rest, never logged, never sent to an agent.
- **A project with no budget (P18).** Until someone sets one, only the installation's daily ceiling stops a project's spending. The project page says so in plain words.
- **A source mark that is wrong (P19).** A story could cite a document for something it does not say. The gate proves the document exists; only the reviewer checks what it says. Add cases for a false citation to the reviewer's suite.
- **Rewriting someone's item badly (P23).** A change request rewrites text a person wrote. The person sees before and after and can edit before consenting, the old text is kept, and the change can be undone. If the item changed in the tracker after the preview, the write is refused and the preview is made again.
- **Jira differs by site.** Issue types and the epic link vary between Jira projects. PR 13 starts by checking the test site and Atlassian's documentation, and may need the owner to decide what is supported.
- **Stories with no repo.** The build step that exists today starts from a GitHub issue in a repo. It keeps working for projects that use GitHub, and nothing builds a story that lives in Jira. That is outside this plan.
