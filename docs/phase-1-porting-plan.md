# Phase 1 porting plan: backlog refinement into Hephaestus

Status: agreed, 2026-12-14. Source: `Improving-AI-Certification` at `44b015e` (`wf-v3`). Target: `hephaestus` at `0581412`.

## Goal

A loose brief becomes a PRD, then reviewed stories published as proposed GitHub issues. At any point the workflow can stop for a human decision that can be answered and resumed.

This covers the architecture doc's Phase 1 except checks against the existing backlog and the GitHub Projects board, which come after it. Acceptance tests (test writer and test review) move to Phase 2, where gate G4 uses them.

The certification repo stays frozen. We copy from it and never edit it.

## Decisions made (2026-12-14)

| # | Decision | Consequence |
|---|---|---|
| D1 | Start from a rough brief and produce a PRD; the user does not need to bring one | New Intake Analyst, PRD schema and gate G1, with new evals. Nothing in the certification repo covers these |
| D2 | Tool-free agents call the Messages API directly | New `messages` runtime, the fifth in the architecture doc |
| D3 | Start on Sonnet, then test Haiku | `defaultTier: sonnet`; switch an agent to Haiku only if it scores 95% or higher on the same evals |
| D4 | Approve in a web UI that will later be hosted in the cloud | See "Built for the cloud" |
| D5 | A human approves the PRD before stories are written | Second fixed approval point; the architecture doc has one |
| D6 | GitHub sign-in from the start, with an allow-list of users | Approvals carry a verified identity; built in PR 6 |

## Workflow

1. **Intake.** Redact the brief. The Intake Analyst asks clarifying questions or drafts a PRD with numbered requirements.
2. **G1.** Code checks the sections and IDs; the Requirements Auditor looks for conflicts, ambiguity and gaps.
3. **PRD approval.** A human edits, approves or rejects it (D5).
4. **Triage, per requirement.** The certification prompt, unchanged: ready, split, or needs a human.
5. **Story writer and adversarial review.** The certification loop, unchanged.
6. **G2.** Code checks that every requirement traces to at least one story.
7. **Publish** as proposed GitHub issues.

The same path handles three kinds of input:

- **Rough brief** (the normal case): a paragraph, notes or an email. Unknowns that remain after the questions are marked open, never invented.
- **Existing PRD:** converted to our format, with questions only about gaps.
- **Tiny request:** a PRD with a single requirement and few or no questions. There is no separate shortcut.

Keeping triage between the PRD and the story writer means the ported prompts still receive the input they were tested on: one standalone request.

## Built for the cloud

Phase 1 still runs locally, but nothing in it should assume that:

- **State** lives in PostgreSQL only: no run files, and no decisions held in memory.
- **Approvals** are checked on the server against the signed-in user. Each records the user, a hash of the exact content and the time, and works once.
- **Secrets** come from environment variables, so a cloud secret store can supply them. The GitHub key is read from a file path today; accept its value too.
- **Workers** can restart or run more than once without repeating a step or duplicating an issue.
- **Runtimes** for this phase need no Docker. The local Docker runtime stays a development option.

Choosing a host, deployment, GitHub webhooks and multi-tenant access are separate work after Phase 1.

### Before hosting

From the security review of sign-in (GitHub PR 7). None of these is needed while the app is reachable only from `127.0.0.1`.

- [ ] Keep the allow-list in the database, or add a command to revoke access, so removing someone needs no restart.
- [ ] Protect against someone with write access to the database:
  - [x] Key the session hashes with a secret (`HEPH_SESSION_KEY`, required over https).
  - [ ] Allow only one run per decision, so an old answer cannot be replayed.
- [ ] Limit how often one client can try to sign in or submit an answer.
- [x] Use a `__Host-` session cookie and send `Strict-Transport-Security`. Both apply when `HEPH_PUBLIC_URL` is https.
- [x] Delete expired sessions. Each sign-in deletes the expired and ended ones.
- [ ] Check how the host's proxy sets `x-forwarded-host`, which Next.js trusts when it checks where a form came from.
- [ ] Review the GitHub App's settings, and repeat the security review against the hosted setup.

## Step 0: fix the foundation first

| Problem | Where | Fix |
|---|---|---|
| A crashed run leaves its issue labelled `in-progress`, so polling skips it forever | `apps/worker/src/flows/hello.ts`, `github.ts` | Mark the run failed and clear the label on error; reconcile stale `running` rows at startup |
| Pinned repos default to a runtime that does not exist | `packages/core/src/placement.ts` | Refuse at startup, or wait with a clear reason, before any label changes |
| Daily budget is checked only before attempt 1 | `hello.ts` | Check before every attempt; add a per-run cap (certification used $0.50) |
| Crashes count toward model escalation | `hello.ts`, `router.ts` | Count crashes separately; only gate failures escalate |
| A crashed attempt is recorded as $0 | `ledger.ts`, `runtimes/managed.ts` | Retrieve usage after an error where possible; otherwise record cost as unknown |

Found while fixing these: pg-boss ignored `singletonKey` under its default queue policy, so one issue could be queued and run several times. PR 1 also fixes that.

Also close the Phase 0 exit check: one operation's ledger cost matches the Anthropic Console.

## File mapping

### Port in Phase 1

| Certification | Hephaestus | What changes |
|---|---|---|
| `agents/triage/prompts/v2.md` | `factory/agents/triage.yaml` + prompt file | Category `triage` |
| `agents/story-writer/prompts/v5.md` | `factory/agents/story-writer.yaml` + prompt file | Category `story_writing`; output is Markdown, not JSON |
| `agents/adversarial-review/prompts/v2.md` | `factory/agents/story-reviewer.yaml` + prompt file | Category `requirements`. Kept separate from the new Requirements Auditor, which reviews PRDs |
| `factory/checks/contracts.mjs` (triage, review) | `packages/core/src/schemas.ts` | Zod schemas, including the cross-field rules (for example, `split` needs two or more features) |
| `factory/checks/story.mjs` | `packages/core/src/gates/story.ts` | Return `GateVerdict`; check the role too (see "Do not copy as is") |
| `factory/checks/secrets.mjs`, `leakCheck` in `run.mjs` | `packages/core/src/gates/secrets.ts` | Also apply to issue text in the hello flow, where email addresses are kept because a change may need them |
| `factory/run.mjs` (routing, loops) | `apps/worker/src/flows/refine.ts` | Checkpoints in `workflow_runs`, not files |
| `factory/decision.mjs`, resume in `run.mjs` | `packages/core/src/decisions.ts` + worker resume job | Uses `decision_requests` |
| `DECIDE` text and `writeReview` in `run.mjs` | Decision Inbox page in `apps/web` | Keep the wording: why it stopped, what to decide, what approving means |
| `factory/checks/promptfoo.mjs` (triage, story, review) | `evals/adapters.ts` | Import the real gates, so evals and production judge the same way |
| The three agents' eval configs | `evals/<agent>/` | Run through the same prompt builder as production |
| `e2e/dataset.json`, `scripts/e2e.mjs` | `evals/e2e/` | Success is "stories approved" or "sent to a human" |
| `tests/workflow.test.mjs`, `checks.test.mjs`, `fixtures/stub.mjs` | Vitest suites + `ScriptedRuntime` | Carry over each branch and the bypass cases that still apply |

### New in Phase 1 (no certification source)

| Piece | Hephaestus |
|---|---|
| Intake Analyst | `factory/agents/intake-analyst.yaml` + prompt file, category `strategic_planning` |
| Requirements Auditor (G1) | `factory/agents/requirements-auditor.yaml` + prompt file. Reuse triage's vague, conflict and security rules |
| PRD schema and checks (G1, G2) | `packages/core/src/schemas.ts`, `gates/prd.ts` |
| Intake and PRD pages | `apps/web` |
| Evals | `evals/intake-analyst/`, `evals/requirements-auditor/`, plus briefs for the end-to-end set. Cover all three kinds of input |

### Already covered

| Certification | Hephaestus equivalent |
|---|---|
| `factory/trace.mjs`, `pricing.json` | Ledger and `model_pricing`. Add prompt version and hash, which the ledger lacks, and a "why did this fail" view |
| `factory/sentinel.mjs` step files | `workflow_runs.checkpoint`. Transitions must be transactional |
| `factory/workflow.config.json` | Persona YAML and config |

### Phase 2

Test writer and test review prompts, `checkTests`, `checkTestReview`, and their evals. G4 needs tests that compile and fail for the right reason, but these skeletons import helper files that do not exist yet. They will need rework, not just a copy.

### Leave behind

`manifest.yaml`, `validate-manifest.mjs`, `package.sh`, `evidence/`, `reports/`, recorded results, and the iteration logs. `factory/hooks/guard.mjs` is optional: its frozen-evals rule is useful if AI agents will edit this repo.

## Do not copy as is

1. **Output format.** Certification rejects fenced JSON; Hephaestus requires a fenced `json` block. Add an output kind per persona (`json_block`, `bare_json`, `markdown`) and keep the evaluated format for ported prompts.
2. **Prompt shape.** Certification sends one user message with `{{variables}}`; Hephaestus separates system and user prompts. Moving text between them changes the prompt, so port it unchanged first and re-evaluate any split.
3. **Secret hashes.** Plain SHA-256 of a short password can be guessed offline. Use a keyed hash.
4. **Human-supplied text.** On resume, certification does not redact secrets a human types into the decision. Redact decision text before any agent sees it.
5. **Role check.** `checkStory` can verify the role, but the runner never passes it, so only the evals enforce it. Pass it in production too.
6. **Retry meaning.** Certification allows three story drafts on one model. Hephaestus escalates after two failures. Treat a reviewer's "revise" as a draft round with its own cap, not as evidence that a bigger model is needed.

## Data model changes

- New `requests` table: redacted brief, keyed secret fingerprints, source, target repo, status (done in PR 5).
- New `prds` table (versioned content, hash, audit, approver) and `requirements` table (PRD, ID, text), done in PR 7. PR 8 links requirements to story drafts for traceability.
- `requests`: add `workflow` (`intake` for a brief, `refine` for one request) and the status `prd_approved` (done in PR 7).
- Traceability (done in PR 8): each requirement gets its own request (`requests.requirement_id`, `parent_request_id`), whose approved story drafts point at the issue they were published as (`story_drafts.story_id`). A brief ends as `published`.
- New tables for sign-in users and the allow-list.
- `workflow_runs`: `story_id` is required today, but a request has no story yet. Make it nullable and add `request_id`, with a check that one is set.
- `stories`: `number` is required, so store drafts separately (`story_drafts`) until the issue exists.
- `operations`: add `prompt_version` and `prompt_sha256` (done in PR 3), and `step` (PR 5), which names the feature, agent and draft round, in place of `feature_index`.
- `decision_requests`: make `story_ref` nullable (a paused request may have no story), and add the decision payload, its hash, and `consumed_at` for single use.
- `runtime` enum: add `messages` (done in PR 3).

## Build order

| PR | Contents | Done when |
|---|---|---|
| 1 | Step 0 fixes | Tests cover crash recovery, per-attempt budget and pinned repos |
| 2 | Gates, schemas and redaction | Ported check tests pass, including the "password from the console" false positive |
| 3 | Output kinds, prompt files, `messages` runtime | Each ported agent runs once and writes a correct ledger row |
| 4 | Evals for the three ported agents | Each suite scores 95% or higher on Sonnet |
| 5 | Migrations and the requirement-to-story flow | Scripted tests cover ready, split, revise, escalate, leak and budget stop |
| 6 | Sign-in, Decision Inbox, resume; stories with TBD ask a person (done) | Altered, reused, unfinished or unauthorized decisions are refused; a restart does not lose a paused run |
| 7 | Intake Analyst, Requirements Auditor, G1, PRD pages and their evals (done) | A brief becomes an approved PRD; both suites score 95% or higher |
| 8 | G2, publishing and end-to-end evals (done) | See exit criteria |
| 9 | Haiku comparison (done) | Each agent's default tier is set from eval results |

The story flow comes before the PRD step on purpose: it has known-good results to check against, so it proves the new runtime and evals before we add untested agents.

PR 8 publishes issues with a `factory:proposed` label and never `factory:approved`; approval stays human. Publishing must be idempotent, so a retry cannot create duplicate issues.

## Exit criteria

- A one-page brief becomes an approved PRD and proposed issues in the sandbox repo, with every requirement traced to a story and the full cost in the ledger.
- The 20-request dataset, entering at triage and run three times each, reaches the expected end state at least 95% of the time.
- All 24 human-decision runs stop for a human.
- A paused run can be answered in the UI and resumed after a worker restart.

The two end-to-end criteria were met on 2026-12-29: 96.7% (58 of 60) and 24 of 24, for $0.90. Approved stories that then ask a person to fill in TBD details count as reaching the expected end. See `evals/SCORES.md`.

The Haiku comparison ran the same day. Triage, the story writer and the intake analyst moved to Haiku; the story reviewer and the requirements auditor stay on Sonnet. On that mix the end-to-end eval scored 98.3% (59 of 60) and 24 of 24, for $0.42.

For reference, certification scored 90.0%, 98.3% and 100% across three versions, at about $0.03 per run. Those runs also included the two test agents, so the numbers are not directly comparable.

## Risks

- **Small dataset.** Twenty requests, already used for tuning. Add fresh cases from real requests before trusting the score.
- **Thin requests.** Certification's one failure in `wf-v2` was a vague split feature that the writer kept embellishing. Expect it again. Since PR 5, reaching the draft cap sends the request to a human instead of failing the run.
- **Scope creep.** Phase 1 now spans intake, a PRD editor, sign-in and an inbox. Keep each UI page minimal, and leave hosting and backlog overlap for later.
- **Untested PRD agents.** They have no baseline or dataset. Write the example briefs and expected results before the prompts.
