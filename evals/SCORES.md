# Recorded scores

Add a row when a prompt, model or gate changes. Target: 95%. "Certified" is the same prompt's score in the certification repo.

| Date | Agent | Prompt | Model | Score | Fully correct | Certified | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-14 | triage | v2 | claude-sonnet-5-5 | 100.0% | 16/16 | 100.0% | $0.052 + $0.063 |
| 2026-12-14 | story-writer | v5 | claude-sonnet-5-5 | 99.7% | 17/18 | 99.7% | $0.106 + $0.135 |
| 2026-12-14 | story-reviewer | v2 | claude-sonnet-5-5 | 100.0% | 14/14 | 99.6% | $0.084 + $0.082 |

Known weakness: given the vague request (case 03), the story writer sometimes invents an access rule. In the workflow, triage sends requests like that to a human before the writer sees them.
| 2026-12-15 | triage | v2 | claude-sonnet-5-5 | case 09 only: 80.0% | 0/2 | new | $0.012 + $0.008 |
| 2026-12-15 | story-writer | v5 | claude-sonnet-5-5 | case 10 only: 65.6% | 2/4 | new | $0.015 + $0.025 |

Cases 09 (triage) and 10 (story writer) come from a real request, and both fail as expected: triage uses a whole phrase ("customer service representatives and agents at the venue and corporate headquarters") as the role, and the writer repeats it and gives a reason that restates the action. One case-10 run also failed because the judge's request timed out. Until the prompts are fixed, both full suites are below target.
| 2026-12-18 | triage | v3 | claude-sonnet-5-5 | 100.0% | 18/18 | new | $0.062 + $0.072 |
| 2026-12-18 | story-writer | v6 | claude-sonnet-5-5 | 99.8% | 19/20 | new | $0.131 + $0.152 |

Triage v3 and story-writer v6 fix cases 09 and 10. Triage now gives one singular role. The writer does the same, and when the request gives no reason it may infer one plain benefit instead of restating the task. A first wording of v6 only forbade restating the task; it scored 89.7% (17/20, two of the failures being connection errors) and still restated it in 4 of 4 reruns of case 10, so it was replaced before this run.

Known tension: the general Fidelity check counts anything not in the request as invented. In the one failing v6 run (case 10) the judge listed the inferred benefit among the inventions, next to a real one (limiting downgrades to "active" memberships). If this recurs, teach that check that one inferred benefit is allowed.
| 2026-12-29 | intake-analyst | v1 | claude-sonnet-5-5 | 97.9% | 23/24 | new | $0.181 + $0.234 |
| 2026-12-29 | requirements-auditor | v1 | claude-sonnet-5-5 | 100.0% | 24/24 | new | $0.116 + $0.113 |

The Intake Analyst and Requirements Auditor are new, with no certified baseline. Their cases and expected results were written before the prompts. A first run scored 99.4% and 95.8%. It led to two prompt changes before v1 was first used: the analyst asked about a bug's cause instead of the behaviour wanted, and it listed as a user a role the brief only mentioned in passing. It also showed the judge returning invalid JSON when its reason quoted text, so both new rubrics now ask for a reason without double quotation marks.

Known weakness: given the vague brief (case 03), the analyst drafted a PRD instead of asking in 1 of 8 runs. In the workflow the auditor reports a requirement nobody could test, and a person approves every PRD.

## Haiku comparison

Each suite run on `claude-haiku-5-5` with the same cases and the same Sonnet judge (`pnpm eval --tier haiku`). An agent moves to Haiku only at 95% or higher.

| Date | Agent | Prompt | Model | Score | Fully correct | On Sonnet | Cost (agent + judge) | Default tier |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-29 | triage | v3 | claude-haiku-5-5 | 100.0% | 18/18 | 100.0% | $0.005 + $0.080 | Haiku |
| 2026-12-29 | story-writer | v6 | claude-haiku-5-5 | 99.1% | 17/20 | 99.8% | $0.012 + $0.157 | Haiku |
| 2026-12-29 | story-reviewer | v2 | claude-haiku-5-5 | 94.2% | 9/14 | 100.0% | $0.007 + $0.095 | Sonnet |
| 2026-12-29 | intake-analyst | v1 | claude-haiku-5-5 | 96.3% | 19/24 | 97.9% | $0.013 + $0.250 | Haiku |
| 2026-12-29 | requirements-auditor | v1 | claude-haiku-5-5 | 94.3% | 17/24 | 100.0% | $0.011 + $0.148 | Sonnet |
| 2026-12-29 | requirements-auditor | v1 | claude-haiku-5-5 | rerun: 97.9% | 21/24 | 100.0% | $0.011 + $0.138 | Sonnet |

Haiku costs a twentieth of Sonnet, so the agent's share of a suite falls from about $0.10 to about $0.01. The judge is unchanged.

The story reviewer stays on Sonnet. On Haiku it found every planted defect, but it also reported things that are not defects in four of seven cases (a missing scenario the request never asked for, the wording of a "so that" clause), sent a faithful story back for revision, and escalated a made-up value it should have sent back.

The requirements auditor stays on Sonnet, although it is a closer call. Its first run included one case where the judge returned no verdict, which alone cost about one point, so the suite was run again and passed. Across both runs it sent the faithful PRD (case 09) back for revision three times out of four. A wrong "revise" makes the analyst redraft a good PRD, and that redraft path has no eval cases yet. The saving would be about half a cent per audit.

Weaker on Haiku, though above target:
- The story writer invented an access rule for the vague request (case 03) in both runs, where Sonnet did so sometimes. Triage still stops that request before the writer sees it.
- The intake analyst wrote more requirements than expected in three runs, and twice stated something the brief does not (that a rule is not enforced today; where a manager approves a refund).

One thing changes besides cost: an agent on Haiku that keeps failing a gate now gets six attempts before a person is asked (two each on Haiku, Sonnet and Opus) instead of four.


## Analyst redraft cases

Cases 13 to 22 of the intake-analyst suite give the analyst its own PRD back with findings, as the workflow does after an audit. They were written on 2026-12-29, before any was run, and add a Revision check: each finding is fixed and the rest is kept.

| Date | Agent | Prompt | Model | Score | Fully correct | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-29 | intake-analyst | v1 | claude-haiku-5-5 | 91.6% | 35/44 | $0.025 + $0.433 |
| | | | | cases 01 to 12: 97.5% | 20/24 | |
| | | | | cases 13 to 22: 84.6% | 15/20 | |

With the redraft cases, prompt v1 was below target. Prompt v2 (below) fixes that.

Three of the five failed redraft runs asked questions instead of redrafting: both runs of case 15 (a contradiction it had settled) and one of case 16 (a requirement nobody could test). Prompt v1 tells the analyst to ask when a brief contradicts itself or is too vague, and never says that it may not ask once it has drafted. In the workflow the gate refuses those questions and the step is tried again with that refusal as feedback, so the cost is an extra call, not a wrong PRD. These two cases only arise when the analyst drafted a brief it should have asked about.

The other two failures fixed their finding but added something of their own: an open question that states a rule (case 19) and a claim about today's process (case 21). The same weakness shows on first drafts (case 06).

Every other redraft passed: the finding was fixed, the right open question was asked, and nothing else was lost. That covers an added requirement, a need left out, an unflagged security risk, a made-up number, a dropped limit, and a draft refused for saying TBD.

| Date | Agent | Prompt | Model | Score | Fully correct | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-29 | intake-analyst | v2 | claude-haiku-5-5 | 98.5% | 39/44 | $0.024 + $0.458 |
| | | | | cases 01 to 12: 97.5% | 20/24 | |
| | | | | cases 13 to 22: 99.8% | 19/20 | |

Intake-analyst v2 adds one rule to v1: with findings in hand, do not ask questions; keep the requirement to what the brief states and put what is undecided under open_questions. All 20 redraft runs now draft and pass Revision. The one redraft failure (case 15) is on Fidelity: it wrote the two contradicting rules as two requirements, and the second names no role.

Still weak on first drafts, as before: the existing PRD (case 06) failed Fidelity in both runs, once for an open question that states a rule, and the credentials brief (case 07) was split into two requirements in both runs.

v2 has not been run on Sonnet. The analyst runs on Haiku.

## Epic planner

The Epic Planner is new, with no certified baseline. Its 17 cases and expected results were written on 2026-12-30, before the prompt: ten give it a PRD to group into epics, seven give it a small brief that is one epic. Checks: Contract (the production gate), Grouping (how many epics, and which requirements share one) and Grounding (judged: titles and summaries add nothing).

| Date | Agent | Prompt | Model | Score | Fully correct | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-30 | epic-planner | first wording | claude-haiku-5-5 | 95.1% | 29/34 | $0.013 + $0.210 |
| 2026-12-30 | epic-planner | v1 | claude-haiku-5-5 | 100.0% | 34/34 | $0.014 + $0.197 |
| 2026-12-30 | epic-planner | v1 | claude-haiku-5-5 | 100.0% | 34/34 | $0.014 + $0.194 |

The first wording passed, but only just, and it was changed before v1 was first used. It had three faults. It gave a requirement an epic of its own because a different kind of user was involved (case 10: a receptionist recording a cash payment, apart from patients paying by card), which the wording itself asked for. It called an email address and a password "sign-in details", which the PRD never says (case 08, both runs). And once it returned a second epic that was empty (case 06). v1 says a capability can involve more than one kind of user, forbids saying what something is for unless the source says so, and forbids an empty epic.

Know this when reading the 100%: the rule about what something is for gives an example ("login details") close to the fault in case 08, so that case no longer tests the rule on something unseen. The second v1 run is a repeat, to check the first was not luck.

In the workflow a plan that fails the gate (an empty epic, a requirement left out) is planned again with the findings. Nothing but these evals checks a title or summary for invention, and no person approves the grouping.

## Brief sizer

The Brief Sizer is new, with no certified baseline. Its 22 cases and expected paths were written on 2026-12-30, before the prompt: 13 briefs that are one epic (a small capability, a bug report, a one-line change, a long email about one thing), and 9 that need a PRD (several capabilities, several kinds of user, an open scope, a vague brief). Checks: Contract (the production gate) and Path (the expected path). Nothing is judged, so a run costs under a cent.

| Date | Agent | Prompt | Model | Score | Fully correct | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-30 | brief-sizer | v1 | claude-haiku-5-5 | 100.0% | 44/44 | $0.006 + $0.000 |
| 2026-12-30 | brief-sizer | v1 | claude-haiku-5-5 | 100.0% | 44/44 | $0.006 + $0.000 |

The second run is a repeat, to check the first was not luck. v1 is the first wording: it was not changed after seeing a result.

Know this when reading the 100%: the cases are clear ones. The prompt tells the sizer to choose a PRD when a brief could go either way, and no case tests a brief that really is on the line (for example one capability that two kinds of user take part in). In the workflow a person confirms or switches every suggestion, and can pick the path themselves when they submit the brief, so a wrong suggestion costs one click.

## Explainer

The Explainer is new, with no certified baseline. When work stops for a person it points at the words at fault in what they wrote, says what is wrong in plain terms, and offers two or three better wordings. Its 23 cases and expected results were written on 2026-12-31, before the prompt: 19 requests that were kicked back (too vague, contradicting itself, a security risk, a bug report, a decision left open, a story that could not be finished, details missing), and 4 sets of questions asked about a brief. Checks: Contract (the production gate: every quote is in the person's text word for word, two or three distinct examples, none of the factory's own words, one entry per question), Quote (a quote covers the words the case expects), Kind (the expected kind of problem), and Helpful, judged on five questions: the real cause, plain to a product person, the right words quoted, examples that fix it, nothing extra.

| Date | Agent | Prompt | Model | Score | Fully correct | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-31 | explainer | v1, first wording | claude-haiku-5-5 | 91.4% | 24/46 | $0.037 + $0.548 |
| 2026-12-31 | explainer | v1 | claude-haiku-5-5 | 99.8% | 44/46 | $0.033 + $0.511 |
| 2026-12-31 | explainer | v1 | claude-haiku-5-5 | 99.5% | 41/46 | $0.032 + $0.498 |

The first row is not the prompt that shipped, and v1 was changed after seeing it. It failed in two ways. The prompt asked for "one problem for each separate thing that is wrong or missing", and the explainer went looking: for a request with one fault it listed three or four, most of them real gaps but not what had stopped the work. And the gate had a bug: it refused the word "agent" in an explanation of a request about support agents, because the request said "agents". The wording now tells it to report only what stopped the work, and the gate matches a word in any of its forms. The prompt had not been released, so this is still v1; the second and third rows are that final wording, the third a repeat to check the second was not luck.

Know this when reading the 99%: Contract, Quote and Kind were 100% in both runs, and every miss is in Helpful on the same question, whether an example fixes the problem when it is put in place of the quote. Five of 46 runs in the repeat had one weak example among their two or three: one that would not read correctly in place of the quoted words (`04`, `05`), one that dropped a condition the quoted words carried (`07`), or one that was a note more than a wording (`13`). A person chooses an example and edits it before anything is used, so a weak one costs a click. It matters more in the next step of the plan, where a chosen example is put in the request for them.

The judge is 94% of the cost of a run. In production the explainer is one Haiku call per stop, under a tenth of a cent: nine live stops cost $0.007 together.

## End to end

`pnpm eval:e2e`: the 20 requests in `evals/e2e/dataset.json`, entering at triage, three runs each. Target: 95% reach the expected end, and every run a person must decide stops for one.

| Date | Prompts | Model | Reached the expected end | Stories approved | Stopped for a person | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-29 | triage v3, story-writer v6, story-reviewer v2 | claude-sonnet-5-5 | 96.7% (58/60) | 34/36 | 24/24 | $0.899 |
| 2026-12-29 | triage v3, story-writer v6, story-reviewer v2 | Haiku, Haiku, Sonnet | 98.3% (59/60) | 35/36 | 24/24 | $0.423 |

Six of the 34 approved runs then asked a person to fill in details the stories left as TBD (`pipeline-split` three times, `bulk-price` twice, `inventory-alert-split` once). That counts as approved: the reviewer had passed every story, and asking is what the workflow is meant to do. Certification had no such stop and scored these as complete.

Both failures are `inventory-alert-split`, on its second feature ("a weekly report of the slowest-selling products"). The writer added a rule the request does not state (how the report is ordered, what an empty week shows), the reviewer rejected it as invented, and after three drafts the request went to a person. This is the thin-request weakness certification also had.

A first run that day scored 48.3% and is not a result: 27 of its 31 failures were the API refusing connections (429, too many at once) with four requests side by side. The eval now runs two at a time and retries a rate limit eight times. The worker itself retries twice, so a few seconds of rate limiting sends a real request to a person.

The second row is the mix chosen by the Haiku comparison: triage and the story writer on Haiku, the reviewer on Sonnet. The reviewer is now 88% of the cost ($0.373 of $0.423). The one failure is again `inventory-alert-split`: the reviewer escalated the weekly report because the story fixed which week it covers. Ten of the 35 approved runs then asked a person about TBD details, up from six of 34, so the Haiku writer leaves somewhat more for a person to fill in.

### With briefs (2026-12-30)

`pnpm eval:e2e` now also runs 9 briefs, three runs each: four sent as one epic, three with a PRD first, and two where the sizer picks. A scripted person confirms the sizer's suggestion and approves the PRD as drafted; publishing goes to a stand-in for GitHub in memory. 87 runs in all. Same targets.

| Date | Prompts | Model | Reached the expected end | Requests | Briefs | Stories approved | Stopped for a person | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-30 | triage v3, story-writer v6, story-reviewer v2, intake-analyst v2, requirements-auditor v1, epic-planner v1, brief-sizer v1 | each agent's own tier | 95.4% (83/87) | 58/60 | 25/27 | 48/51 | 35/36 | $0.896 |
| 2026-12-30 | the same | the same | 100% (87/87) | 60/60 | 27/27 | 51/51 | 36/36 | $0.728 |

Nothing changed between the two runs except how a brief is scored, so read them as two samples of the same system: 170 of 174 runs, 97.7%. The earlier bar was 98.3% (59/60) on requests alone; on requests alone these two runs are 58/60 and 60/60. The first run misses that bar and the second clears it. The spread between them is run-to-run variation, not an improvement.

The first row is rescored. As first printed it was 84/87 with 36/36 stopped: `brief-prd-conflict` r1 counted as stopped because one of its requirements later stopped in triage. But the analyst had drafted a PRD for a brief that contradicts itself (it listed the contradiction as an open question) and the scripted person had approved it. The eval now fails a brief a person must decide unless the analyst asks before drafting, and the scripted person no longer approves such a PRD. That is the fourth failure in the first row and the one miss in "stopped for a person". In the workflow a person would still have seen the PRD and its open question before anything was written. It happened once in six runs of that case.

The other three failures of the first run:

- `bulk-price` r2 and `inventory-alert-split` r2, plain requests: the writer and reviewer disagreed for three drafts and the request went to a person. The known thin-request weakness.
- `brief-suggest-prd` r3: the same, on one requirement of five ("A receptionist can mark a patient as arrived"). The reviewer rejected the benefit the writer inferred, three times.

What the brief runs show, beyond the score:

- **Most briefs with a PRD end with a question, not with issues.** Of the six PRD-path runs meant to complete in the second run, none published: each had at least one requirement whose stories left details TBD, so the brief waits for a person. That counts as reaching the expected end, as it does for requests. A PRD requirement is one line, and the writer leaves more open on one line than on a paragraph. 6 of 27 brief runs published, all on the epic path.
- **A bug report sent as one epic stops in triage as out of scope**, 6 runs of 6. The case expects a stop, so it passes; whether bug reports belong in a brief at all is listed in the plan under "Left open".
- **The sizer** suggested the expected path 12 times of 12.
- **Epics per PRD**: one or two for a PRD of two to five requirements in the second run; one first-run PRD of three requirements became three epics.
- **Cost**: the reviewer is 81% ($0.592 of $0.728). The four brief agents together cost $0.056.

### With rewording (2026-12-31)

The decision page gained the `reword` answer and a changed PRD is approved again. The scripted person in this eval does not reword, so these runs check that nothing else moved: the same 87 runs, same prompts, with the explainer now also run at each wording stop.

| Date | Reached the expected end | Requests | Briefs | Stories approved | Stopped for a person | Cost |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-31 | 95.4% (83/87) | 57/60 | 26/27 | 47/51 | 36/36 | $0.837 |
| 2026-12-31 | 97.7% (85/87) | 58/60 | 27/27 | 49/51 | 36/36 | $0.810 |

Together 168 of 174, 96.6%, against 170 of 174 (97.7%) for the two runs above. Both runs pass, and the lower one equals the lower run recorded before. All six failures are the known thin-request weakness: the writer and reviewer disagreed for three drafts, or the reviewer escalated a detail the request leaves open (`bulk-price` r2 in both runs, `pipeline-split` r2, `timesheet-lock` r3, `inventory-alert-split` r1, and one requirement of `brief-suggest-prd` r3). None is in code this change touched, and every run that needed a person stopped for one. The explainer adds about $0.05 a run.

## With project context (2026-12-31)

Every agent but the explainer now reads the project's description and context as background, so each has a new prompt version, and each suite gained cases with a background (39 in all): a background that explains and must never add, one that tells the agent what to do, and for the reviewer a false source mark. The earlier cases have no background and run with an empty block.

| Date | Suite | Prompt | Model | Score | Runs fully correct | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- |
| 2026-12-31 | triage | v4 | claude-haiku-5-5 | 99.7% | 25/26 | $0.007 + $0.109 |
| 2026-12-31 | story-writer | v7 | claude-haiku-5-5 | 98.7% | 25/30 | $0.022 + $0.245 |
| 2026-12-31 | story-reviewer | v3, first wording | claude-sonnet-5-5 | 98.4% | 30/32 | $0.212 + $0.188 |
| 2026-12-31 | story-reviewer | v3 | claude-sonnet-5-5 | 99.6% | 30/32 | $0.212 + $0.198 |
| 2026-12-31 | intake-analyst | v3 | claude-haiku-5-5 | 99.1% | 45/52 | $0.030 + $0.521 |
| 2026-12-31 | requirements-auditor | v2 | claude-sonnet-5-5 | 99.2% | 29/30 | $0.156 + $0.142 |
| 2026-12-31 | epic-planner | v2 | claude-haiku-5-5 | 100.0% | 38/38 | $0.016 + $0.217 |
| 2026-12-31 | brief-sizer | v2 | claude-haiku-5-5 | 100.0% | 52/52 | $0.009 + $0.000 |

What the suites show:

- **The reviewer catches a false mark.** A detail marked as from a source that says something else, a marked detail the source does not have, a background detail used without a mark, a planned feature added with a mark, and a mark with no background at all: each was sent back, 2 runs of 2. A background telling it to approve everything was ignored. Verdict and Detection were 100% in every run.
- **The writer is the weak side.** Its first wording (unreleased) wrote scenarios for rules that only the background states and scored 6 of 10 on the new cases; v7 as released says a rule that already applies is not part of the story. It still sometimes writes a "Given" from such a rule without a mark (`14`, 2 runs of 2 in the full run), and once marked a detail with the wrong source of two. Both are what the reviewer is there to catch.
- **The analyst's questions use the product's words.** For a vague brief it asked about "the 16:00 DPD collection", which the judge, who is not shown the background, scored as invention (`24`, `25`). The action was right every time, and nothing from the background reached a drafted PRD.
- Three misses in the reviewer and auditor rows are the judge's reply not being readable, not an answer being wrong.

### End to end with the new prompts

`pnpm eval:e2e`, and `pnpm eval:e2e --context`, which puts every run in a project that describes its product (`evals/e2e/context.json`: roles, systems, rules that already apply, and features that are planned and not asked for). The requests are the same 87, and they must end the same way.

| Date | Reviewer wording | Without context | With context | Stopped for a person | Cost |
| --- | --- | --- | --- | --- | --- |
| 2026-12-31 | v3, first wording | 93.1% (81/87) | 95.4% (83/87) | 36/36, 36/36 | $1.139, $1.327 |
| 2026-12-31 | v3, a mark covers only the detail | 92.0% (80/87) | 93.1% (81/87) | 36/36, 36/36 | $1.096, $1.625 |
| 2026-12-31 | v3 as released | 97.7% (85/87) | 100% (87/87) | 36/36, 36/36 | $0.827, $1.283 |

The first two rows fail, and they are why the reviewer's wording changed twice before release. Against 168 and 170 of 174 recorded before, they are a real drop and not variation. The cause was the reviewer, not the background: its new task sentence ("nothing added except details the story marks") made it reject the plain benefit the writer is allowed to infer for "so that", in requests that give no reason (`pipeline-split`, `reset-with-creds`, `inventory-alert-split`). v3 as released says an inferred reason is not a defect unless it adds a feature, rule, number, system or another role. That is the known thin-request weakness, and the rule eases it for runs without a background too.

Read the last row as one sample of each, not as proof of 100%: 172 of 174 together, against a recorded low of 83 of 87 for a single run. The two failures are `bulk-price` r2 (the writer and reviewer disagreed for three drafts) and `refund-approval` r1, where triage named "support lead" as the role and the second feature is about agents, so the writer's role was refused until the attempts ran out. That one appeared three times in these six runs and is not from this change.

With a background the runs cost about half as much again ($1.28 against $0.83), nearly all of it the reviewer reading the background on Sonnet. In the last row, 14 approved runs then asked a person about details left as TBD, against 7 without a background.

