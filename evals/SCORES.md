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
