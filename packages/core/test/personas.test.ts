import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkOutput, choosePlacement, loadPersonas, promptHash, promptVariables, renderPrompt } from "../src/index.js";

const AGENTS = join(import.meta.dirname, "../../../factory/agents");

describe("prompt templates", () => {
  it("fills in every variable once, leaving braces in values alone", () => {
    expect(renderPrompt("A {{x}} B {{ y }} {{x}}", { x: "{{y}} $& $1", y: "2" })).toBe("A {{y}} $& $1 B 2 {{y}} $& $1");
  });

  it("refuses a missing or unknown variable, but accepts an empty one", () => {
    expect(() => renderPrompt("{{x}}", {})).toThrow("not given: x");
    expect(() => renderPrompt("{{x}}", { x: "1", z: "2" })).toThrow("no variable: z");
    expect(() => renderPrompt("{{toString}}", {})).toThrow("not given: toString");
    expect(renderPrompt("[{{x}}]", { x: "" })).toBe("[]");
  });
});

describe("persona files", () => {
  it("runs the ported agents on the exact prompts that were evaluated", async () => {
    const personas = await loadPersonas(AGENTS);
    // Hashes of the certification repo's files at 44b015e. If one changes, it needs a new version and new evals.
    const expected = [
      ["triage", 2, "triage", ["request"], "ac8d3c161395d56287f0c8d506a1327cb337f5a2960027f39e13620460d0c196"],
      ["story-writer", 5, "story", ["request", "findings"], "5358bf557a0fca9b249e13ec44bca7c8e75ad22bea3e6c0b587be04b2d5feac1"],
      ["story-reviewer", 2, "story_review", ["request", "story"], "47d5871b717133185810dc99f124977a3d9076a3b0b5a1b84c93d174e26ab43d"],
    ] as const;
    for (const [name, version, output, variables, hash] of expected) {
      const p = personas.get(name)!;
      expect(p).toMatchObject({ version, output, runtime: "messages", defaultTier: "sonnet", tools: [] });
      expect(promptVariables(p.promptTemplate!)).toEqual(variables);
      expect(promptHash(p.promptTemplate!)).toBe(hash);
    }
    expect(personas.get("hello")?.promptTemplate).toBeUndefined();
  });

  it("rejects a persona that could not run as written", async () => {
    const base = "name: x\nversion: 1\ncategory: triage\noutput: triage\n";
    const load = async (yaml: string) => {
      const dir = await mkdtemp(join(tmpdir(), "personas-"));
      await writeFile(join(dir, "x.yaml"), base + yaml);
      return loadPersonas(dir);
    };
    await expect(load("system: s")).resolves.toBeDefined();
    await expect(load("")).rejects.toThrow("exactly one of system and prompt");
    await expect(load("system: s\nprompt: p.md\nruntime: messages")).rejects.toThrow("exactly one");
    await expect(load("prompt: p.md")).rejects.toThrow("needs runtime: messages");
    await expect(load("system: s\nruntime: messages\ntools: [bash]")).rejects.toThrow("has no tools");
    await expect(load("prompt: p.md\nruntime: messages")).rejects.toThrow("cannot read prompt");
    await expect(load("prompt: ../p.md\nruntime: messages")).rejects.toThrow("must be inside");
    await expect(load("system: s\nbudgetUSD: 1")).rejects.toThrow("budgetUSD");
  });
});

describe("output kinds", () => {
  const triage = '{"decision":"ready","role":"customer","features":["Customers can cancel."],"reason":"One capability."}';
  const story = [
    "# Cancel an order", "", "As a customer, I want to cancel an order so that I am not charged.", "",
    "## Description", "Orders can be cancelled.", "", "## Acceptance Criteria",
    "Scenario: A", "Given an order", "When I cancel", "Then it is cancelled",
    "Scenario: B", "Given a shipped order", "When I cancel", "Then it is refused",
  ].join("\n");

  it("takes bare JSON bare, and a change proposal only from a fenced block", () => {
    expect(checkOutput("triage", { finalText: triage, stopReason: "end_turn" }).value).toMatchObject({ decision: "ready" });
    expect(checkOutput("triage", { finalText: `\`\`\`json\n${triage}\n\`\`\``, stopReason: "end_turn" }).value).toBeNull();
    const proposal = '{"summary":"s","files":[{"path":"a","content":""}],"claims":{"filesChanged":["a"]}}';
    expect(checkOutput("change_proposal", { finalText: proposal, stopReason: "end_turn" }).value).toBeNull();
    expect(checkOutput("change_proposal", { finalText: `Done\n\`\`\`json\n${proposal}\n\`\`\``, stopReason: "end_turn" }).value).not.toBeNull();
  });

  it("returns a story unchanged, and checks its role", () => {
    const result = { finalText: story, stopReason: "end_turn" };
    expect(checkOutput("story", result, { role: "customer" }).value).toBe(story);
    expect(checkOutput("story", result, { role: "warehouse lead" }).value).toBeNull();
  });

  it("never accepts an answer that was cut off or declined, however complete it looks", () => {
    for (const stopReason of ["max_tokens", "refusal"]) {
      expect(checkOutput("story", { finalText: story, stopReason })).toMatchObject({ verdict: { passed: false }, value: null });
    }
  });
});

describe("messages placement", () => {
  const policy = { defaultRuntime: "managed", byPersona: { triage: "messages" }, byRepo: {}, pinnedRepos: ["a/pinned"] } as const;
  const runner = { localAvailable: true, waitedSeconds: 0, maxLocalWaitSeconds: 0, configured: ["managed", "local", "messages"] } as const;
  const place = (persona: string, configured: typeof runner.configured | readonly ["local"] = runner.configured) =>
    choosePlacement({ ...policy, pinnedRepos: [...policy.pinnedRepos] }, { persona, repo: "a/pinned" }, { ...runner, configured });

  it("runs a messages persona for a pinned repo, but keeps every other persona local", () => {
    expect(place("triage")).toMatchObject({ kind: "place", runtime: "messages" });
    expect(place("hello")).toMatchObject({ kind: "place", runtime: "local" });
    expect(place("triage", ["local"])).toMatchObject({ kind: "wait" });
  });
});
