import { ClaimLostError, updateRun, type ClaimedRun, type Explanation, type GateVerdict, type Persona } from "@hephaestus/core";
import { runStep, type FlowDeps } from "./step.js";

/** The stops that are about what the person wrote. The others (a failing service, a budget, a fault of ours) have nothing to point at. */
export const EXPLAINED = new Set(["vague", "conflict", "security", "out-of-scope", "judgment", "draft_cap", "open_questions", "clarify"]);

export type Explainer = Persona & { output: "explanation" };

/** An explanation, with the text its quotes were taken from: a page highlights them in exactly that text. */
export interface Explained extends Explanation {
  text: string;
}

/** Kept in the run's checkpoint, so a worker that dies after the explainer answered does not pay for it again. */
export interface ExplainedStop {
  key: string;
  value: Explained;
}

export interface ExplainRequest {
  /** Absent where no explainer is configured: the stop is then shown with its fixed wording. */
  persona: Explainer | undefined;
  run: ClaimedRun;
  checkpoint: Record<string, unknown> & { explained?: ExplainedStop };
  repo: string | null;
  storyRef: string;
  /** Made only when the explainer is asked: making it can fail, and a stop that needs no explanation must not fail with it. */
  leakCheck: () => (output: string) => GateVerdict;
  stop: { type: string; operationId: string | null };
  /** What the person wrote: quotes come from here and nowhere else. */
  text: string;
  findings?: string[];
  story?: string;
  questions?: string[];
}

/**
 * Say why work stopped in the person's own terms: the words at fault, what is wrong, and wordings to start from.
 * It can make a stop clearer and must never block one. If the explainer cannot be asked, keeps failing its
 * checks, or anything else goes wrong, this returns null and the stop is shown with its fixed wording.
 * Only losing the run to another worker is passed on, because then the stop is not ours to record.
 */
export async function explain(deps: FlowDeps, req: ExplainRequest): Promise<Explained | null> {
  const { persona, run, checkpoint, stop, text } = req;
  if (!persona || !EXPLAINED.has(stop.type)) return null;
  const key = `${stop.type}:${stop.operationId ?? "none"}`;
  if (checkpoint.explained?.key === key) return checkpoint.explained.value;
  try {
    const questions = req.questions ?? [];
    const outcome = await runStep(deps, {
      run,
      repo: req.repo,
      storyRef: req.storyRef,
      leakCheck: req.leakCheck(),
      step: `explain-${key}`,
      persona,
      description: `explain: why it stopped (${stop.type})`,
      outputOptions: { explainSource: { text, ...(questions.length ? { questions: questions.length } : {}) } },
      // The evaluated prompt has no place for the gate's findings, so a retry asks again unchanged.
      input: () => ({
        stop: stop.type,
        text,
        findings: (req.findings ?? []).join("\n"),
        story: req.story ?? "",
        questions: questions.map((q, i) => `${i + 1}. ${q}`).join("\n"),
      }),
      record: async (tx, _operation, explanation) => {
        checkpoint.explained = { key, value: { ...explanation, text } };
        await updateRun(tx, run, { checkpoint });
      },
    });
    if (outcome.kind === "passed") return checkpoint.explained?.value ?? null;
    deps.log("no explanation for this stop", { storyRef: req.storyRef, type: stop.type, why: outcome.kind === "wait" ? outcome.reason : outcome.stop.type });
    return null;
  } catch (err) {
    if (err instanceof ClaimLostError) throw err;
    deps.log("the explainer failed; the stop is shown without an explanation", { storyRef: req.storyRef, type: stop.type, err: String(err) });
    return null;
  }
}
