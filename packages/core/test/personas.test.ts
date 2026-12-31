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
      ["triage", 4, "triage", ["request", "context"], "1987e1685969b92081e4020ef819e0b2a82bc88da58d5cbbaf370868826f087c", "haiku"],
      ["story-writer", 7, "story", ["request", "context", "findings"], "9bf03ccb80b4b9f1ee5462c7558dc72821885dba4ed1211ab0d604852d1b4825", "haiku"],
      ["story-reviewer", 3, "story_review", ["request", "context", "story"], "1d66afec97e929cb79f8f15c4070a8f20a99ced0c4a4336d17bb46ef887a2121", "sonnet"],
      // New in Hephaestus, with no certification baseline. The analyst is on v2 (see evals/SCORES.md).
      ["intake-analyst", 3, "intake", ["brief", "context", "answers", "findings"], "1904831e3ccbc60bbfc00dfc044a7138891183be5bebfb518c35a9af26b29ca6", "haiku"],
      ["requirements-auditor", 2, "prd_audit", ["brief", "prd", "context"], "a4f8645974b920eb7b1ddafd5629264d0fd3b09cb84e50e52d6c9dd4641e813f", "sonnet"],
      ["epic-planner", 2, "epics", ["prd", "brief", "context", "findings"], "68c477f9978d073eae81724de4fd7d14f266a01cfca19b76e5c0ee54335995a4", "haiku"],
      ["brief-sizer", 2, "sizing", ["brief", "context"], "b94d7fb27cb0344111a78621ec3a1e79d129a48db9ed3aa8d1340e06dd7d8211", "haiku"],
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
