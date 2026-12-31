# Hephaestus

Agentic software factory: turns business requirements into PRDs and user stories, then builds, tests, reviews and ships them with Claude agent teams. Adversarial quality gates, cheapest-capable model routing, human-in-the-loop decisions, and per-operation cost tracking.

> **Status: Phase 0 (foundations).** One "hello" persona runs the loop end to end:
> approved GitHub issue → agent → quality gate → `factory/*` branch → draft PR → ledger row with tokens and cost.
> See the [architecture doc](https://claude.ai/artifact/Sxzo4iZ399wqLDzGfkGVDL) for where this is going.

## How it fits together

```
 GitHub issue (factory:approved)
        │  polled every 60s (webhooks can't reach localhost)
        ▼
 apps/worker ── Model Router (Haiku → Sonnet → Opus; Fable only by human approval)
        │     ── Placement (managed | local | messages | self-hosted | actions)
        ▼
 AgentRuntime ── Managed Agents session (Anthropic cloud)    ← default
              ├─ Local Docker container (Claude Agent SDK)    ← opt-in
              └─ Messages API, one request                    ← personas without tools
        │
        ▼
 Gates (schema, claim-vs-evidence) ──fail──► retry with findings / escalate / Decision Request
        │ pass
        ▼
 Control plane commits to factory/issue-N and opens a draft PR (agents never hold GitHub credentials)
        │
        ▼
 PostgreSQL ledger ──► apps/web (Next.js) cost and operations view
```

| Path | What it is |
| --- | --- |
| `packages/core` | Ledger schema (Drizzle + PostgreSQL), pricing and cost calculation, Model Router, placement policy, gates, persona loader |
| `apps/worker` | pg-boss worker: GitHub polling, the hello, brief-to-PRD and request-to-story flows, Managed Agents, local Docker and Messages API runtimes |
| `apps/web` | Next.js app on `127.0.0.1:3000`: submit briefs, approve PRDs, answer questions, and see the operations ledger |
| `packages/runner` | Agent SDK runner used inside the local container (and later on GitHub Actions runners) |
| `factory/agents/*.yaml` | Persona definitions: model tier, tools, budget, prompt, output kind |
| `factory/agents/prompts/*.md` | Evaluated prompts, one file per version. Never edit one in place: add a version and run its evals |
| `evals` | Scored test cases for agent prompts, run through production code |

## Prerequisites

- Node.js 22+, pnpm 10 (`corepack enable`), Docker Desktop
- An Anthropic API key, ideally in a dedicated workspace with a spend limit
- A GitHub App installed on a **throwaway sandbox repo**, with these repository permissions:
  Contents (read/write), Issues (read/write), Pull requests (read/write), Metadata (read)

## Setup

```bash
pnpm install
cp .env.example .env.local          # fill in ANTHROPIC_API_KEY, GITHUB_APP_ID, key path, HEPH_REPOS
docker compose up -d                # PostgreSQL
pnpm build
pnpm db:migrate
pnpm db:seed                        # model pricing (verify the rates in packages/core/src/pricing-seed.ts)
pnpm --filter @hephaestus/worker setup:managed   # prints MANAGED_AGENT_ID / MANAGED_ENVIRONMENT_ID for .env.local
pnpm runner:build                   # optional: image for the local runtime
pnpm dev                            # worker + web on http://localhost:3000
```

Then, in the sandbox repo, open an issue such as *"Add a HELLO.md that greets contributors"* and label it `factory:approved`. Within a minute the worker picks it up, labels it `factory:in-progress`, and either opens a draft PR or labels it `factory:blocked` with a comment explaining why.

### Turn a request into stories

With the worker running, submit a request in plain words:

```bash
pnpm request "Customers should be able to cancel an order before it ships."
pnpm request --file /path/to/brief.txt --repo owner/name
pnpm request --show <id>          # progress, cost, finished stories, or the question it stopped on
```

Triage routes the request. Each feature then gets a story, which a reviewer approves or sends back, up to three drafts. The workflow stops and asks a person when only a person can decide, when a story leaves details as TBD, and when a draft, retry or budget limit is reached. Only stories that come from a brief are published as GitHub issues. Every finished story, published or not, can be read at http://127.0.0.1:3000/stories, with the epic it belongs to.

### Projects

A project is one product: its name, a short description, background for a newcomer, the repositories it lives in, and the one repository its issues go to. Open **Projects** in the web app to add or change one. Everyone who can sign in sees every project. The first project is made for you by `pnpm db:migrate` from `HEPH_REPOS`, and everything submitted before projects existed is in it. A brief is submitted to a project, and the Briefs and Stories lists show one project at a time; a switcher appears above them when there is more than one. Every agent reads the project's description and context as background about the product. It helps them understand a brief, and it never adds to one: a feature, rule or number that only the background states is not built. A story may take a detail the request needs and the background gives, and then marks it with where it came from, for example "(from: Project context)". A mark that names a source the project does not have is refused by code, and the reviewer checks that the source really says it.

### Spending limits

Agents cost money each time they work. You can set a limit for a project or for yourself, by day, week or month, and a limit for one brief in total. Project limits are on the project's page, your own are under **Spending limits**, and a brief's is on the brief form and the brief's page. Before every step the worker checks every limit that applies, together with `HEPH_DAILY_BUDGET_USD` for the whole installation, and the lowest wins. Work that could pass a limit pauses without asking anything. **Waiting on you** and the brief say which limit it was and where to change it, and the work starts again within a minute of the limit being raised, or when its period ends. Periods are counted in UTC and weeks start on Monday. A new project has no limit until someone sets one.

### Submit a brief, and choose its path

A brief is a rough description of what you need: a paragraph, meeting notes, an email or an existing PRD. Submit one at http://127.0.0.1:3000/briefs, or from the command line:

```bash
pnpm request --brief "Warehouse leads need to reprint shipping labels for packed orders."
pnpm request --brief --file /path/to/brief.txt --repo owner/name   # --repo is needed when HEPH_REPOS lists more than one
pnpm request --brief --prd --file /path/to/brief.txt               # pick the path yourself: a PRD first
pnpm request --brief --epic "Let customers cancel an order before it ships."   # or one epic and its stories, with no PRD
```

A brief takes one of two paths. **PRD first** is for several capabilities, several kinds of user, or a scope that is still open: an analyst writes a PRD, and you approve it before any story is written. **One epic** is for one capability or one change that a few stories can cover: the stories are written straight from the brief, with no PRD and no approval before them.

You can pick the path when you submit the brief. If you leave it open, the Brief Sizer suggests one with its reason, and the brief stops once for you to confirm the suggestion or choose the other path.

### Turn a brief into a PRD

The Intake Analyst writes a PRD with numbered requirements. If the brief is too vague, contradicts itself or is not a request for new behaviour, it first asks up to five questions, once; you answer them in the Decision Inbox, and anything you leave unanswered becomes an open question in the PRD. The Requirements Auditor then compares the PRD with the brief, and the analyst redrafts from its findings, up to three drafts.

Every PRD stops for a person. On the approval page you can edit any section, then approve or reject. Approving signs exactly the text you approved: the worker checks the signature, stores that version as approved, and records each requirement. If the auditor still had findings after the third draft, they are shown above the PRD for you to fix.

### From an approved PRD to proposed issues

Approving a PRD first has the Epic Planner group its requirements into epics: requirements about the same capability share one, and each requirement is in exactly one. Nobody approves the grouping, since it only decides how the issues are organised; the brief's page shows it. Then a story request starts for each requirement. Each goes through the same triage, writing and review as a request you submit yourself, and stops for a person in the same cases. The brief's page shows each requirement's progress and links to any question waiting for you.

When every requirement has finished, the worker checks that each one has at least one approved story (gate G2). With no story at all there is nothing to publish. Otherwise nothing is sent yet: the brief stops and shows you exactly what will be created and where, each epic with its stories by title, and names any requirement that has no story and is left out, for example because you rejected it. Publishing starts only when you confirm that list. The confirmation counts for that list alone: if a story changed in the meantime you are asked again, and a publish that fails halfway carries on without asking again. Each epic then becomes a GitHub issue in the brief's repository, labelled `factory:proposed` and `factory:epic`, and each story becomes an issue labelled `factory:proposed`, attached to its epic as a sub-issue, with a footer naming its requirement, PRD and epic.

### From a small brief to one epic

On the one-epic path there is no PRD and nothing to approve before the stories. The Epic Planner names the epic, and the brief's own text goes through triage, writing and review as one request. It stops for a person in the same cases as a request you submit yourself: when the brief is vague or contradicts itself, when it is a bug report or a question rather than a request for new behaviour, and when a story leaves details as TBD. If you reject it there, the brief is rejected. Otherwise, once you confirm the list of what will be created, the epic is published as one issue with its stories as sub-issues.

The factory never applies `factory:approved`: a person swaps the label on GitHub, and only then does an agent work on a story's issue. Nothing is ever built from an epic: the worker skips any issue labelled `factory:epic`, even one that also carries `factory:approved`. Publishing is safe to repeat. Each issue carries a hidden marker, and the worker looks for it among the issues the App has opened before creating one, so a crash or a retry does not create a second issue.

### Answer questions in the Decision Inbox

Open http://127.0.0.1:3000 and sign in with GitHub. The first page is **Waiting on you**: every question that has stopped work until a person answers, oldest first, each with the brief it belongs to and one button that leads to the answer. The same count is in the navigation, and a brief that is waiting says so in a banner at the top of its page. Everything is in one of three states, worded the same on every page: working, waiting on you, or done. Each question's page says in plain words what happened and what you can do. The ledger of agent calls is at `/ledger`. When work stops because of what was written (a vague request, a contradiction, a missing detail, or questions about a brief), an agent called the explainer also works out which of your words are at fault, what is wrong in plain terms, and two or three better wordings. Code checks that every quote is in your own text word for word. The question's page shows your text with those words marked and numbered. Under each number is what is wrong, the better wordings as buttons, and a box for your own: choosing an example copies it into the box, marked as an example until you change it. Only what is in a box is used, in place of the marked words, and the page shows the text as it will be sent. The reworded request is read again from the start, and its first wording is kept. When the text is a requirement of an approved PRD, rewording it makes a new version of the PRD, and the brief stops for you to approve it: the page shows the requirement before and now, and only the reworded requirement can still be edited. Once approved, only that requirement's stories are written again; the others keep theirs and every requirement stays in its epic. Questions about a brief work the same way: each shows the words of the brief it is about and example answers to start from. If the explainer fails, the question is asked anyway with its fixed wording and the form below. For each question about a request you can also reject the request, continue (when the factory itself stopped, such as a budget limit), or, under "Advanced", correct it yourself: set the role and features, and keep, edit or clear each story. A story you leave in place is approved as written, by you; a cleared one is written and reviewed again.

Every answer is signed with `HEPH_APPROVAL_KEY` and applied once. The worker checks the signature before acting, and asks again if an answer was changed after it was given or its author has since been taken off the allow-list.

Sign-in setup, in the GitHub App's settings: set the **Callback URL** to `http://127.0.0.1:3000/auth/callback`, copy the **Client ID**, and generate a **client secret**. Put them in `.env.local` with `HEPH_ALLOWED_GITHUB_USERS` and `HEPH_APPROVAL_KEY` (see `.env.example`). Open the app at `127.0.0.1`, not `localhost`, or the sign-in cookie will not match.

List people in `HEPH_ALLOWED_GITHUB_USERS` as account ID and username, such as `12345:alice`. Find the ID at `https://api.github.com/users/USERNAME`. Only the ID is checked, because someone else can claim a username its owner gave up. **Restart `pnpm dev` after changing the list**: until then, someone you removed keeps their access.

Credentials and email addresses are removed before a request is saved. Set `HEPH_FINGERPRINT_KEY` to submit requests that contain any: it lets the factory reject an output that repeats one.

### Run one agent by hand

To try one story agent (`triage`, `story-writer` or `story-reviewer`) outside the workflow, which costs about a cent and writes a ledger row:

```bash
pnpm --filter @hephaestus/worker agent triage request="Customers should be able to cancel an order before it ships."
pnpm --filter @hephaestus/worker agent story-writer request=@/path/to/request.txt findings=
```

## Phase 0 exit checks

1. **Cost accuracy.** For one operation, compare the ledger's `cost_usd` (from the session's `list_cost`) with the Anthropic Console. The UI shows our own token-based calculation beside it.
2. **Guardrails.** Confirm which hooks Managed Agents enforces (protected tests, planned paths, schema on stop). Whatever it can't enforce moves to the Agent SDK runtimes.
3. **Local isolation.** Set `HEPH_DEFAULT_RUNTIME=local`, run the same issue, and confirm the container has no host mounts and is removed afterwards (`docker ps -a`).

## Design rules this code already follows

- **Usage comes from the provider**, never from the agent's own report. Managed sessions use `usage.list_cost`; local runs are priced from tokens with an effective-dated price list.
- **One operation = one ledger row**, written *before* the agent runs so crashes still leave a trace.
- **Escalation is evidence-driven.** Two attempts per tier, gate findings fed back into the retry, automatic escalation stops at Opus, and Fable needs a human decision.
- **Crashes are not evidence.** A runtime crash or timeout retries on the same tier; three in one run raise a Decision Request.
- **A busy provider is not a crash.** When the API is rate limiting or overloaded (429 or 529), the run pauses and tries again at the next poll. It asks a person only after 30 refusals of one step.
- **Budgets assume the worst.** The daily and per-run caps are checked before every attempt. A running operation, or one whose cost was lost, counts at its full allowance, and the ledger shows a lost cost as `unknown`, not $0.
- **Runs survive restarts.** PostgreSQL decides which runs are alive. An abandoned run is recovered after about three minutes and continues from its ledger history; accepted work is republished, not redone.
- **Paid work is saved once.** An agent's result and its ledger row are written in one transaction, so a restart repeats at most the step that was interrupted.
- **Agents never get GitHub credentials.** The control plane writes branches and PRs with short-lived App installation tokens, and only to `factory/*` branches.
- **People decide, provably.** Only allow-listed GitHub users can sign in. Sessions are stored as hashes, and each decision records who made it and is signed, so the worker refuses one whose content or author was changed. This does not stop someone who can already write to the database: they could still replay an old answer or create a session. Closing that gap is on the [before hosting](docs/phase-1-porting-plan.md#before-hosting) list.
- **Untrusted input is data.** Issue text and repo content are fenced in the prompt and the persona is told not to follow instructions inside them.

## Testing

```bash
pnpm test                       # unit tests (router, placement, pricing, gates)
DATABASE_URL=... pnpm test      # also runs the hello-flow integration tests against PostgreSQL
```

## Evals

`pnpm test` is free. Evals call the real API, so they run only when asked, never in CI:

```bash
pnpm eval                        # every agent's suite, about $2, nearly all of it for the judge
pnpm eval triage                 # one suite
pnpm eval triage --tier haiku    # would a cheaper model do?
pnpm eval triage --filter "^09"  # only matching cases
pnpm eval --concurrency 4        # requests side by side (default 2)
```

Each case runs twice through the production prompt builder, runtime and gates, then a Sonnet judge scores what code cannot check. An agent needs 95% to use a model. Run the suite before changing a prompt, a model or a gate. Cases are in `evals/cases`; record scores in `evals/SCORES.md`. Full results go to `evals/results`, which git ignores. Evals are not recorded in the ledger and do not count toward its budgets.

The end-to-end eval sends whole requests and briefs through the production workflow with real agents:

```bash
pnpm eval:e2e                              # 20 requests and 9 briefs, three runs each, about $0.90
pnpm eval:e2e --repeat 1 --filter vague    # fewer runs
pnpm eval:e2e --filter "^brief-"           # only the briefs
pnpm eval:e2e --tier haiku                 # every agent on another tier
```

A run succeeds when it ends where `evals/e2e/dataset.json` expects: every story approved by the reviewer, or stopped for a person to decide. Approved stories that leave details as TBD, which the workflow asks a person to fill in, count as approved and are reported separately. A brief goes through the brief workflow, with a scripted person who confirms the path the sizer suggests and approves the PRD as drafted and confirms the publish when every requirement has a story, and publishes to a stand-in for GitHub that lives in memory. A brief succeeds when its stories are published under an epic with none left outside one, or when it stops only for a person to fill in details. A brief a person must decide succeeds when it stops before anything is written: with a PRD, when the analyst asks its questions instead of drafting; as one epic, when its request stops. It passes when 95% of runs succeed and every run that needs a person's decision stops for one. It uses its own database, named after yours with `_e2e` added, so a running worker never picks these requests up. It starts no new run once `--max-usd` (default 6) is spent.

## Notes

- The Claude Agent SDK (used by `packages/runner`) is distributed under Anthropic's own terms, not MIT. Hephaestus depends on it as a package and does not redistribute it.
- Managed Agents is a beta API (`managed-agents-2026-04-01`); all calls are isolated in `apps/worker/src/runtimes/managed.ts`.

## Contributing

Contributions are welcome. Please sign off your commits (`git commit -s`) to certify the [Developer Certificate of Origin](https://developercertificate.org/).

## License

[MIT](LICENSE) © 2026 Peter Karaganis
