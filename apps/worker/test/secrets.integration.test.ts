/** Credentials in an issue or README must not reach a prompt, a table, a commit or a PR. */
import { describe, expect, it } from "vitest";
import { createDb, eq, schema, type AgentTask, type Config } from "@hephaestus/core";
import { runHello, type HelloDeps } from "../src/flows/hello.js";
import type { GitHubAdapter } from "../src/github.js";

const url = process.env.DATABASE_URL;
const reply = (content: string) =>
  "```json\n" + JSON.stringify({ summary: "s", files: [{ path: "A.md", content }], claims: { filesChanged: ["A.md"] } }) + "\n```";

describe.skipIf(!url)("hello flow secrets (integration)", () => {
  const db = createDb(url!);

  it("redacts inputs, rejects leaks and placeholders, and stores no secret", async () => {
    const number = Math.floor(Math.random() * 1e9);
    const ref = `github:test/secrets#${number}`;
    const seen: string[] = [];
    const prompts: AgentTask[] = [];
    const replies = [reply("pw hunter2secret"), reply("pw [REDACTED]"), reply("mail help@acme.example")];
    const note = (...args: unknown[]) => void seen.push(JSON.stringify(args));
    const deps: HelloDeps = {
      db,
      github: {
        repoContext: async () => ({ defaultBranch: "main", readme: "api_key: readme1secret", files: [] }),
        setLabels: async () => undefined,
        comment: async (...a: unknown[]) => note(a),
        commitToBranch: async (...a: unknown[]) => (note(a), "sha"),
        openDraftPr: async (...a: unknown[]) => (note(a), { number: 1, url: "u" }),
      } as unknown as GitHubAdapter,
      runtimes: {
        managed: {
          kind: "managed",
          available: async () => true,
          run: async (task) => {
            prompts.push(task);
            return {
              finalText: replies[prompts.length - 1] ?? "",
              usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWrite5mTokens: 0, cacheWrite1hTokens: 0 },
              externalId: "s",
              stopReason: "end_turn",
            };
          },
        },
      },
      persona: {
        name: "hello", version: 1, category: "code_generation", maxTurns: 1, budgetUsd: 0.25,
        timeoutSeconds: 60, tools: [], system: "t", output: "change_proposal",
      },
      policy: { defaultRuntime: "managed", byPersona: {}, byRepo: {}, pinnedRepos: [] },
      config: { HEPH_DAILY_BUDGET_USD: 1_000_000, HEPH_RUN_BUDGET_USD: 100, HEPH_MAX_LOCAL_WAIT_SECONDS: 0 } as Config,
      log: note,
    };
    await runHello(deps, {
      repo: "test/secrets",
      issue: { number, title: "Use token abc123xyz", body: "password: hunter2secret, contact help@acme.example", labels: [], htmlUrl: "" },
    });

    const ops = await db.select().from(schema.operations).where(eq(schema.operations.storyRef, ref));
    const stories = await db.select().from(schema.stories).where(eq(schema.stories.ref, ref));
    expect(ops.sort((a, b) => a.attempt - b.attempt).map((o) => [o.status, o.gate])).toEqual([
      ["failed_gate", "secret-leak"],
      ["failed_gate", "secret-leak"],
      ["succeeded", "G5-claims"],
    ]);
    const everything = JSON.stringify([seen, prompts, ops, stories]);
    for (const secret of ["hunter2secret", "abc123xyz", "readme1secret"]) expect(everything).not.toContain(secret);
    expect(prompts[0]!.prompt).toContain("help@acme.example");
  });
});
