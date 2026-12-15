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
