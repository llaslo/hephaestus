/** The parts of a promptfoo results file we use. */
export interface EvalFile {
  results: {
    results: {
      score: number;
      success: boolean;
      error?: string | null;
      cost?: number;
      testCase: { description?: string };
      gradingResult?: {
        componentResults?: { pass: boolean; score: number; reason: string; assertion?: { metric?: string } | null }[];
        tokensUsed?: { prompt?: number; completion?: number };
      } | null;
    }[];
  };
}

/** An agent may use a model only if it scores at least this on that model. */
export const TARGET = 0.95;
/** Judge prices (Sonnet 5.5), USD per token. */
const JUDGE = { prompt: 2 / 1e6, completion: 10 / 1e6 };

export function summarize(file: EvalFile) {
  const rows = file.results.results;
  const metrics = new Map<string, { sum: number; n: number }>();
  const failures: string[] = [];
  let agentUsd = 0;
  let judgeUsd = 0;
  for (const r of rows) {
    agentUsd += r.cost ?? 0;
    const used = r.gradingResult?.tokensUsed;
    judgeUsd += (used?.prompt ?? 0) * JUDGE.prompt + (used?.completion ?? 0) * JUDGE.completion;
    const name = r.testCase.description ?? "(unnamed)";
    const parts = r.gradingResult?.componentResults ?? [];
    for (const c of parts) {
      const metric = c.assertion?.metric ?? "other";
      const m = metrics.get(metric) ?? { sum: 0, n: 0 };
      metrics.set(metric, { sum: m.sum + c.score, n: m.n + 1 });
      if (!c.pass) failures.push(`${name} · ${metric}: ${c.reason}`);
    }
    if (!r.success && !parts.some((c) => !c.pass)) failures.push(`${name}: ${r.error ?? "failed"}`);
  }
  // Mean over cases, with an errored case counting as zero.
  const score = rows.length ? rows.reduce((s, r) => s + (r.error && !r.gradingResult ? 0 : r.score), 0) / rows.length : 0;
  return {
    score,
    runs: rows.length,
    passedRuns: rows.filter((r) => r.success).length,
    metrics: Object.fromEntries([...metrics].map(([k, m]) => [k, m.sum / m.n])),
    failures,
    agentUsd,
    judgeUsd,
    passed: rows.length > 0 && score >= TARGET,
  };
}
