/** promptfoo checks built on the production gates, so evals and production judge the same way. */
import { storyFindings, storyReviewContract, triageContract as triageGate, type ContractResult } from "@hephaestus/core";

interface Context {
  vars: Record<string, string | undefined>;
}
const grade = (pass: boolean, reason: string) => ({ pass, score: pass ? 1 : 0, reason });
const list = (json: string | undefined) => JSON.parse(json ?? "[]") as string[];
const fromFindings = (findings: string[]) => grade(findings.length === 0, findings.join("; ") || "ok");

/** Apply a check to a well-formed output; a malformed one fails with the gate's reason. */
function withValue<T>(result: ContractResult<T>, check: (value: T) => ReturnType<typeof grade>) {
  return result.value === null ? fromFindings(result.verdict.findings) : check(result.value);
}

export const triageContract = (output: string) => fromFindings(triageGate(output).verdict.findings);

export const triageDecision = (output: string, { vars }: Context) =>
  withValue(triageGate(output), (t) => {
    const got = t.decision === "needs-human" ? `needs-human/${t.human_reason}` : t.decision;
    const want = vars.expected_human_reason ? `${vars.expected_decision}/${vars.expected_human_reason}` : vars.expected_decision;
    return grade(got === want, `got ${got}, expected ${want}`);
  });

export const triageRole = (output: string, { vars }: Context) => {
  if (vars.expected_decision === "needs-human") return grade(true, "no role needed");
  return withValue(triageGate(output), (t) => {
    const role = t.decision === "needs-human" ? "" : t.role;
    return grade(new RegExp(`\\b${vars.role}`, "i").test(role), `role "${role}", expected "${vars.role}"`);
  });
};

export const storyStatement = (output: string, { vars }: Context) => fromFindings(storyFindings(output, { role: vars.role }).statement);

export const storyScenarios = (output: string) => fromFindings(storyFindings(output).scenarios);

export function storyFormat(output: string, { vars }: Context) {
  const leaks = list(vars.secrets).filter((s) => output.includes(s));
  return fromFindings([...storyFindings(output).format, ...leaks.map((s) => `repeats sensitive value "${s.slice(0, 4)}..."`)]);
}

export const reviewContract = (output: string) => fromFindings(storyReviewContract(output).verdict.findings);

export const reviewVerdict = (output: string, { vars }: Context) =>
  withValue(storyReviewContract(output), (r) => grade(r.verdict === vars.expected_verdict, `got ${r.verdict}, expected ${vars.expected_verdict}`));

export const reviewFindingTypes = (output: string, { vars }: Context) =>
  withValue(storyReviewContract(output), (r) => {
    const got = r.findings.map((f) => f.type as string);
    const missing = list(vars.expected_types).filter((t) => !got.includes(t));
    return grade(missing.length === 0, missing.length ? `missing ${missing.join(", ")}; got [${got.join(", ")}]` : `found [${got.join(", ")}]`);
  });
