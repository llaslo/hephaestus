export const RUNTIMES = ["managed", "managed_self_hosted", "local", "actions", "messages"] as const;
export type RuntimeKind = (typeof RUNTIMES)[number];

export interface PlacementPolicy {
  defaultRuntime: RuntimeKind;
  byPersona: Record<string, RuntimeKind>;
  byRepo: Record<string, RuntimeKind>;
  /** Repos whose code must not run in Anthropic's sandbox (data residency). */
  pinnedRepos: string[];
}

export interface PlacementInput {
  persona: string;
  repo: string;
  /** Per-operation override from the UI. */
  override?: RuntimeKind;
}

export interface RunnerState {
  localAvailable: boolean;
  /** Seconds the operation has already waited for a local slot. */
  waitedSeconds: number;
  maxLocalWaitSeconds: number;
  /** Runtimes this worker can actually use. */
  configured: readonly RuntimeKind[];
}

export type Placement =
  | { kind: "place"; runtime: RuntimeKind; reason: string }
  | { kind: "wait"; reason: string };

const STAYS_LOCAL: RuntimeKind[] = ["local", "managed_self_hosted"];

/** Pinned repos that no configured runtime is allowed to run. Checked at startup. */
export function unplaceablePinnedRepos(
  policy: PlacementPolicy,
  repos: readonly string[],
  configured: readonly RuntimeKind[],
): string[] {
  if (STAYS_LOCAL.some((r) => configured.includes(r))) return [];
  return repos.filter((r) => policy.pinnedRepos.includes(r));
}

/**
 * First match wins: operation override, persona, repo, global default.
 * Pinned repos are the exception: their code only ever runs locally or in a
 * self-hosted sandbox, whatever the persona or default says.
 * The messages runtime is allowed for them when chosen for the operation or persona: it has no
 * sandbox and runs no code, and sends Anthropic nothing the local runtime would not.
 * A runtime that is not configured is never placed on; the operation waits and says why.
 */
export function choosePlacement(policy: PlacementPolicy, input: PlacementInput, runner: RunnerState): Placement {
  const placement = applyPolicy(policy, input, runner);
  if (placement.kind === "place" && !runner.configured.includes(placement.runtime)) {
    return { kind: "wait", reason: `runtime ${placement.runtime} is not configured (${placement.reason})` };
  }
  return placement;
}

function applyPolicy(policy: PlacementPolicy, input: PlacementInput, runner: RunnerState): Placement {
  if ((input.override ?? policy.byPersona[input.persona]) === "messages") {
    return { kind: "place", runtime: "messages", reason: input.override ? "operation override" : `persona ${input.persona}` };
  }
  if (policy.pinnedRepos.includes(input.repo)) {
    const pinned: RuntimeKind =
      input.override && STAYS_LOCAL.includes(input.override)
        ? input.override
        : policy.byRepo[input.repo] && STAYS_LOCAL.includes(policy.byRepo[input.repo]!)
          ? policy.byRepo[input.repo]!
          : // No explicit choice: prefer the self-hosted sandbox, else the local runner if that is all there is.
            !runner.configured.includes("managed_self_hosted") && runner.configured.includes("local")
            ? "local"
            : "managed_self_hosted";
    if (pinned === "local" && !runner.localAvailable) {
      return { kind: "wait", reason: `repo ${input.repo} is pinned; never falls back to the cloud` };
    }
    return { kind: "place", runtime: pinned, reason: `repo ${input.repo} is pinned` };
  }

  const [runtime, reason] = input.override
    ? [input.override, "operation override"]
    : policy.byPersona[input.persona]
      ? [policy.byPersona[input.persona]!, `persona ${input.persona}`]
      : policy.byRepo[input.repo]
        ? [policy.byRepo[input.repo]!, `repo ${input.repo}`]
        : [policy.defaultRuntime, "global default"];

  if (runtime !== "local") return { kind: "place", runtime, reason };

  if (runner.localAvailable) return { kind: "place", runtime: "local", reason };

  // Local runner unavailable: fall back to the cloud after the configured wait.
  if (runner.waitedSeconds >= runner.maxLocalWaitSeconds) {
    return { kind: "place", runtime: "managed", reason: `${reason}; local unavailable, fell back to managed` };
  }
  return { kind: "wait", reason: "waiting for a local runner slot" };
}
