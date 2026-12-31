import { describe, expect, it } from "vitest";
import {
  explanationContract,
  findSecrets,
  fingerprintSecrets,
  leakGate,
  parseScenarios,
  redact,
  storyGate,
  storyReviewContract,
  triageContract,
} from "../src/index.js";

const story = `# Reprint labels

As a warehouse lead, I want to reprint labels so that damaged ones are replaced.

## Description
Within 30 days.

## Acceptance Criteria
Scenario: Recent order
Given a packed order placed 10 days ago
When the lead reprints
Then a label prints

Scenario: Old order
Given a packed order placed 31 days ago
When the lead reprints
Then reprint is refused
`;

describe("triage contract", () => {
  const ready = { decision: "ready", role: "warehouse lead", features: ["x"], reason: "clear", human_reason: null };
  const passes = (v: unknown) => triageContract(JSON.stringify(v)).verdict.passed;

  it("accepts each route and returns the value", () => {
    expect(triageContract(JSON.stringify(ready)).value).toMatchObject({ decision: "ready", features: ["x"] });
    expect(passes({ ...ready, decision: "split", features: ["a", "b"] })).toBe(true);
    expect(passes({ decision: "needs-human", role: "", features: [], human_reason: "vague", reason: "no need stated" })).toBe(true);
  });

  it("rejects wrong feature counts, missing reasons and unknown routes", () => {
    expect(passes({ ...ready, features: ["a", "b"] })).toBe(false);
    expect(passes({ ...ready, decision: "split" })).toBe(false);
    expect(passes({ ...ready, role: " " })).toBe(false);
    expect(passes({ ...ready, reason: "" })).toBe(false);
    expect(passes({ ...ready, decision: "maybe" })).toBe(false);
    expect(passes({ decision: "needs-human", human_reason: null, reason: "x" })).toBe(false);
  });

  it("rejects fenced, broken and non-object output without throwing", () => {
    for (const bad of ["```json\n" + JSON.stringify(ready) + "\n```", "not json", "", "null", "[]"]) {
      expect(triageContract(bad)).toMatchObject({ verdict: { passed: false }, value: null });
    }
  });
});

describe("story review contract", () => {
  const passes = (v: unknown) => storyReviewContract(JSON.stringify(v)).verdict.passed;
  const finding = { type: "invention", detail: "audit log" };

  it("requires findings exactly when the story is not approved", () => {
    expect(passes({ verdict: "approve", findings: [] })).toBe(true);
    expect(passes({ verdict: "revise", findings: [finding] })).toBe(true);
    expect(passes({ verdict: "escalate", findings: [{ ...finding, type: "judgment" }] })).toBe(true);
    expect(passes({ verdict: "approve", findings: [finding] })).toBe(false);
    expect(passes({ verdict: "revise", findings: [] })).toBe(false);
    expect(passes({ verdict: "revise", findings: [{ ...finding, type: "scope creep" }] })).toBe(false);
  });
});

describe("story gate", () => {
  it("accepts a well-formed story", () => {
    expect(storyGate(story, { role: "warehouse lead" })).toEqual({ gate: "G2-story", passed: true, findings: [] });
    expect(parseScenarios(story)?.map((s) => s.name)).toEqual(["Recent order", "Old order"]);
  });

  it("compares roles by words, not exact text", () => {
    expect(storyGate(story, { role: "Warehouse Leads" }).passed).toBe(true);
    expect(storyGate(story, { role: "the warehouse lead" }).passed).toBe(true);
    expect(storyGate(story, { role: "store manager" }).passed).toBe(false);
    expect(storyGate(story.replace("a warehouse lead", "a user"), { role: "warehouse lead" }).passed).toBe(false);
  });

  it("reports every problem at once", () => {
    const bad = story
      .replace("# Reprint labels", "Reprint labels")
      .replace("Then reprint is refused\n", "")
      .replace("so that", "because");
    expect(storyGate(bad).findings).toHaveLength(3);
  });

  it("rejects a fence, too few scenarios and missing sections", () => {
    expect(storyGate("```\n" + story + "```").passed).toBe(false);
    expect(storyGate(story.slice(0, story.indexOf("Scenario: Old"))).findings).toContain("expected 2 to 5 scenarios, found 1");
    expect(storyGate("").passed).toBe(false);
  });
});

describe("secret redaction", () => {
  it("removes logins and passwords", () => {
    const r = redact("For testing log in as admin@contoso-test.example with password Winter2024!Reset.");
    expect(r.text).toBe("For testing log in as [REDACTED] with password [REDACTED].");
    expect(redact("mail help@acme.example", { emails: false }).text).toBe("mail help@acme.example");
  });

  it.each([
    ["password: hunter2secret", "hunter2secret"],
    ["PASSWORD=correct-horse-battery", "correct-horse-battery"],
    ["DB_PASSWORD=hunter2secret", "hunter2secret"],
    ['{"api_key": "abc123def"}', "abc123def"],
    ["the password is Winter2024!", "Winter2024!"],
    ["Use test key sk-test-4f9a8b7c6d5e4f3a2b1c to try it.", "sk-test-4f9a8b7c6d5e4f3a2b1c"],
    ["https://app:s3cr3t@example.test/feed", "s3cr3t"],
    ["AKIAIOSFODNN7EXAMPLE", "AKIAIOSFODNN7EXAMPLE"],
  ])("finds the secret in %s", (text, secret) => {
    expect(findSecrets(text)).toContain(secret);
    expect(redact(text).text).not.toContain(secret);
  });

  it.each([
    "Reprinting is allowed within 30 days.",
    "Agents reset a customer's password from the admin console.",
    "Developers rotate their API key from the developer portal.",
    "Customers want password self-service from the login page.",
    "Support token-based sign-in and a key-value store.",
    "Enforce a password 30-day expiry.",
    "A password must have 12 characters.",
    "log in with [REDACTED] and password [REDACTED].",
  ])("leaves prose alone: %s", (text) => {
    expect(findSecrets(text)).toEqual([]);
  });

  it("detects a leak from fingerprints alone, even inside a longer string", () => {
    const prints = fingerprintSecrets(["hunter2secret", "a(b1{c"], "k");
    expect(JSON.stringify(prints)).not.toContain("hunter2");
    expect(leakGate("https://u:hunter2secret@example.test/", prints, "k").passed).toBe(false);
    expect(leakGate("x a(b1{c y", prints, "k").passed).toBe(false);
    expect(leakGate("hunter2secre", prints, "k").passed).toBe(true);
    expect(leakGate("anything", [], "k").passed).toBe(true);
  });

  it("does not repeat the secret in its finding", () => {
    const v = leakGate("hunter2secret", fingerprintSecrets(["hunter2secret"], "k"), "k");
    expect(v.findings.join()).not.toContain("hunter2");
  });
});

describe("explanation gate", () => {
  const text = "Shoppers can search by name.\nSearch should be   fast. Support agents see the results.";
  const one = (patch: Record<string, unknown> = {}) =>
    JSON.stringify({ problems: [{ quote: "Search should be fast.", kind: "unmeasurable", explanation: "Nobody could test fast.", examples: ["Results appear within 2 seconds.", "Results appear before the shopper stops typing."], ...patch }] });
  const findings = (output: string, questions?: number) => explanationContract(output, { text, questions }).verdict.findings;

  it("accepts a quote that is in the person's text, whatever the spacing, and an empty one", () => {
    expect(findings(one())).toEqual([]);
    expect(findings(one({ quote: "" }))).toEqual([]);
    expect(explanationContract(one(), { text }).value?.problems[0]).toMatchObject({ kind: "unmeasurable" });
  });

  it("refuses a quote the person did not write, so a highlight can never point at an agent's words", () => {
    expect(findings(one({ quote: "Search must be fast." }))[0]).toContain("is not in the text word for word");
    expect(findings(one({ quote: "search should be fast." }))[0]).toContain("is not in the text word for word");
    expect(explanationContract(one({ quote: "Search must be fast." }), { text }).value).toBeNull();
  });

  it("refuses examples that repeat the quote or each other, and too few or too many", () => {
    expect(findings(one({ examples: ["Search should be fast.", "Results appear within 2 seconds."] }))[0]).toContain("repeats the quote");
    expect(findings(one({ examples: ["Within 2 seconds.", "within 2  seconds."] }))[0]).toContain("two examples are the same");
    expect(findings(one({ examples: ["Only one."] }))).not.toEqual([]);
    expect(findings(one({ examples: ["a", "b", "c", "d"] }))).not.toEqual([]);
  });

  it("refuses the factory's own words in an explanation, unless the person's text uses them", () => {
    expect(findings(one({ explanation: "The reviewer rejected three drafts." }))[0]).toContain('"reviewer", "draft"');
    expect(findings(one({ explanation: "The story leaves this as TBD." }))[0]).toContain("TBD");
    // The person wrote about support agents, so the explanation may too. Examples are theirs to word.
    expect(findings(one({ explanation: "It does not say what a support agent sees." }))).toEqual([]);
    expect(findings(one({ examples: ["Authors can save a draft.", "Authors can publish a draft later."] }))).toEqual([]);
  });

  it("wants one entry per question when questions were asked, and a known kind", () => {
    expect(findings(one(), 1)).toEqual([]);
    expect(findings(one(), 2)[0]).toContain("1 problems and 2 questions");
    expect(findings(one({ kind: "unclear" }))).not.toEqual([]);
    expect(findings("```json\n" + one() + "\n```")).toEqual(["JSON is wrapped in a code fence"]);
  });
});
