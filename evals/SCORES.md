# Recorded scores

Add a row when a prompt, model or gate changes. Target: 95%. "Certified" is the same prompt's score in the certification repo.

| Date | Agent | Prompt | Model | Score | Fully correct | Certified | Cost (agent + judge) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 2026-12-14 | triage | v2 | claude-sonnet-5-5 | 100.0% | 16/16 | 100.0% | $0.052 + $0.063 |
| 2026-12-14 | story-writer | v5 | claude-sonnet-5-5 | 99.7% | 17/18 | 99.7% | $0.106 + $0.135 |
| 2026-12-14 | story-reviewer | v2 | claude-sonnet-5-5 | 100.0% | 14/14 | 99.6% | $0.084 + $0.082 |

Known weakness: given the vague request (case 03), the story writer sometimes invents an access rule. In the workflow, triage sends requests like that to a human before the writer sees them.
