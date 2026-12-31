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
    // The reviewer's hash is the certification repo's file at 44b015e; triage v3 and writer v6 changed it (see evals/SCORES.md).
    // If one changes, it needs a new version and new evals. The tier is the cheapest that scored 95% on the agent's suite.
    const expected = [
      ["triage", 3, "triage", ["request"], "89027d49e0e5a20714e0591ff8e3ede643ced72d1471e7e62375d561a9a7a7be", "haiku"],
      ["story-writer", 6, "story", ["request", "findings"], "c7603c2d3ce3a9c33bb39334b9cc8c7c071f713c3b3b3630893ea9dc1524dbfe", "haiku"],
      ["story-reviewer", 2, "story_review", ["request", "story"], "47d5871b717133185810dc99f124977a3d9076a3b0b5a1b84c93d174e26ab43d", "sonnet"],
      // New in Hephaestus, with no certification baseline. The analyst is on v2 (see evals/SCORES.md).
      ["intake-analyst", 2, "intake", ["brief", "answers", "findings"], "1d04a7a0bcf78dd6f05800e0c3f033c1e5939e5b80a9e77d12efa5dd6307422a", "haiku"],
      ["requirements-auditor", 1, "prd_audit", ["brief", "prd"], "ce57b70b8ce9abd50ddd36309736c9af3595b6045f3b59da4b4675b1ce0d0495", "sonnet"],
      ["epic-planner", 1, "epics", ["prd", "brief", "findings"], "f43a64ad159473272433753d80116e39bce8281249414ada468b2dffa4455554", "haiku"],
      ["brief-sizer", 1, "sizing", ["brief"], "da5250490dd365d3cfde972f3860ec8db62f91d806571ca8b7313229ae7c1cfb", "haiku"],
      ["explainer", 1, "explanation", ["stop", "text", "findings", "story", "questions"], "9de29d0882f1cb45a19b084533005696d924da9fb0a8132deb8eb077f4b52775", "haiku"],
    ] as const;
    for (const [name, version, output, variables, hash, defaultTier] of expected) {
      const p = personas.get(name)!;
      expect(p).toMatchObject({ version, output, runtime: "messages", defaultTier, tools: [] });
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
