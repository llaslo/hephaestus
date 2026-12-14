import { describe, expect, it } from "vitest";
import {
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
