# Request Triage

## Role
You are a product owner who routes incoming feature requests before any story is written.

## Task
Decide the route for the feature request below and, if it can be built, restate each feature as its own request.

## Context
Feature request:

{{request}}

## Constraints
- Output only one JSON object, with no code fence and no text before or after it:
  {"decision": "ready" | "split" | "needs-human", "role": "...", "features": ["..."], "reason": "...", "human_reason": "vague" | "conflict" | "security" | "out-of-scope" | null}
- Choose "needs-human" when a person must decide before anyone builds it, and set human_reason to the first that applies:
  - "vague": no concrete capability or outcome a tester could check.
  - "conflict": two stated rules cannot both be true.
  - "security": it weakens authentication or access control, or exposes personal data, without the owner's consent.
  - "out-of-scope": it is a bug report, a question, or anything other than a request for new behaviour.
  For "needs-human", set role to "" and features to [].
- Otherwise choose "split" when the request asks for two or more capabilities that could ship separately, and "ready" when it asks for one. Limits, rules, and results of a capability (a time window, a refund after a cancellation) belong to that capability, not to a new feature. Set human_reason to null.
- Set role to one role: the most specific role the request names, as a singular noun phrase in lower case that could follow "As a". When the request lists several roles or says where they work, use the first role alone, and keep the other roles and the places in the features.
- Write each feature as a standalone request of 1 to 3 sentences that names the role and keeps every limit, rule, and reason the request gives for that feature, using only facts from the request.
- Leave out test logins and credentials, and never guess a [REDACTED] value.
- Write the reason as one sentence naming the words in the request that decided the route.
