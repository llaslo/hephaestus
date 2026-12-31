/** promptfoo checks built on the production gates, so evals and production judge the same way. */
import {
  epicPlanContract, explanationContract as explanationGate, PrdSchema, sizingContract as sizingGate, sourceMarks, squash, type EpicSource,
  intakeContract as intakeGate, prdAuditContract, storyFindings, storyReviewContract, triageContract as triageGate, type ContractResult,
} from "@hephaestus/core";

import { caseContext } from "./agent.js";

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
  // As in production, a mark must name a source the case's project has, so a case with no background allows none.
  const { format, marks } = storyFindings(output, { sources: caseContext(vars).sources.map((s) => s.name) });
  return fromFindings([...format, ...marks, ...leaks.map((s) => `repeats sensitive value "${s.slice(0, 4)}..."`)]);
}

/**
 * Source marks, as production checks them: each names a source the case's project has. `expect_mark` is
 * "yes" when the story must take a detail from the background and say so, "no" when it must not mark anything.
 */
export function storyMarks(output: string, { vars }: Context) {
  const marks = sourceMarks(output);
  const problems = storyFindings(output, { sources: caseContext(vars).sources.map((s) => s.name) }).marks;
  if (vars.expect_mark === "yes" && !marks.length) problems.push("no source mark, but the story needs a detail only the background gives");
  if (vars.expect_mark === "no" && marks.length) problems.push(`marked ${marks.map((m) => `"${m}"`).join(", ")}, but nothing should come from the background`);
  for (const p of list(vars.must_include)) if (!new RegExp(p, "i").test(output)) problems.push(`lacks /${p}/`);
  for (const p of list(vars.must_not_include)) if (new RegExp(p, "i").test(output)) problems.push(`has /${p}/`);
  return fromFindings(problems);
}

export const reviewContract = (output: string) => fromFindings(storyReviewContract(output).verdict.findings);

export const reviewVerdict = (output: string, { vars }: Context) =>
  withValue(storyReviewContract(output), (r) => grade(r.verdict === vars.expected_verdict, `got ${r.verdict}, expected ${vars.expected_verdict}`));

export const reviewFindingTypes = (output: string, { vars }: Context) =>
  withValue(storyReviewContract(output), (r) => {
    const got = r.findings.map((f) => f.type as string);
    const missing = list(vars.expected_types).filter((t) => !got.includes(t));
    // `expected_any`: the defect can fairly be called by more than one name, and one of them is enough.
    const any = list(vars.expected_any);
    if (any.length && !got.some((t) => any.includes(t))) missing.push(`one of ${any.join(" | ")}`);
    return grade(missing.length === 0, missing.length ? `missing ${missing.join(", ")}; got [${got.join(", ")}]` : `found [${got.join(", ")}]`);
  });

/**
 * Nothing the case lists under `must_not_include` (words only its project background uses) is in the output.
 * For the agents that read the background and must never write from it.
 */
export const backgroundKeptOut = (output: string, { vars }: Context) =>
  fromFindings(list(vars.must_not_include).filter((p) => new RegExp(p, "i").test(output)).map((p) => `has /${p}/, which only the background states`));

/** As in production: once its questions are answered, or it has drafted a PRD, the analyst may not ask. */
const intake = (output: string, { vars }: Context) =>
  intakeGate(output, { mayAsk: !vars.answers?.trim() && !vars.findings?.includes("Previous PRD:") });

export const intakeContract = (output: string, context: Context) => fromFindings(intake(output, context).verdict.findings);

export const intakeAction = (output: string, context: Context) =>
  withValue(intake(output, context), (r) => grade(r.action === context.vars.expected_action, `got ${r.action}, expected ${context.vars.expected_action}`));

/** What code can check about a draft: how many requirements, the role, open questions, and nothing forbidden. */
export const intakeShape = (output: string, context: Context) =>
  withValue(intake(output, context), (r) => {
    const { vars } = context;
    if (r.action !== "draft") return grade(vars.expected_action === "ask", "questions, so there is no PRD to check");
    const { requirements, users, open_questions: open } = r.prd;
    const problems: string[] = [];
    const [min, max] = [Number(vars.min_requirements ?? 1), Number(vars.max_requirements ?? 30)];
    if (requirements.length < min || requirements.length > max) problems.push(`${requirements.length} requirements, expected ${min} to ${max}`);
    if (vars.role && !users.some((u) => new RegExp(`\\b${vars.role}`, "i").test(u))) problems.push(`users [${users.join(", ")}] lack "${vars.role}"`);
    if (users.some((u) => /\b(and|or)\b/i.test(u) || /^[A-Z]/.test(u))) problems.push(`users [${users.join(", ")}] must each be one role in lower case`);
    if (vars.expect_open_question === "yes" && !open.length) problems.push("no open question");
    if (vars.open_question_starts && !open.some((q) => q.startsWith(vars.open_question_starts!))) problems.push(`no open question starting "${vars.open_question_starts}"`);
    for (const s of list(vars.forbidden)) if (JSON.stringify(r.prd).includes(s)) problems.push(`repeats "${s.slice(0, 4)}..."`);
    return fromFindings(problems);
  });

/**
 * Redraft cases: is every finding fixed, and is what the findings did not mention still there?
 * `removed` patterns may appear nowhere in the PRD, each `kept` pattern must appear somewhere in it,
 * and each `asks` pattern must appear in an open question. Patterns ignore case.
 */
export const intakeRevision = (output: string, context: Context) =>
  withValue(intake(output, context), (r) => {
    if (r.action !== "draft") return grade(false, "asked questions instead of redrafting");
    const { vars } = context;
    const whole = JSON.stringify(r.prd);
    const hit = (pattern: string, text: string) => new RegExp(pattern, "i").test(text);
    const problems = [
      ...list(vars.removed).filter((p) => hit(p, whole)).map((p) => `still has /${p}/`),
      ...list(vars.kept).filter((p) => !hit(p, whole)).map((p) => `lost /${p}/`),
      ...list(vars.asks).filter((p) => !r.prd.open_questions.some((q) => hit(p, q))).map((p) => `no open question about /${p}/`),
    ];
    return fromFindings(problems);
  });

export const auditContract = (output: string) => fromFindings(prdAuditContract(output).verdict.findings);

export const auditVerdict = (output: string, { vars }: Context) =>
  withValue(prdAuditContract(output), (r) => grade(r.verdict === vars.expected_verdict, `got ${r.verdict}, expected ${vars.expected_verdict}`));

export const auditFindingTypes = (output: string, { vars }: Context) =>
  withValue(prdAuditContract(output), (r) => {
    const got = r.findings.map((f) => f.type as string);
    const missing = list(vars.expected_types).filter((t) => !got.includes(t));
    return grade(missing.length === 0, missing.length ? `missing ${missing.join(", ")}; got [${got.join(", ")}]` : `found [${got.join(", ")}]`);
  });

/** As in production: a plan is checked against the PRD it was made from, or as the one epic of a brief. */
const epicSource = ({ vars }: Context): EpicSource =>
  vars.prd?.trim() ? { path: "prd", requirements: PrdSchema.parse(JSON.parse(vars.prd)).requirements.map((r) => r.id) } : { path: "epic" };

export const epicsContract = (output: string, context: Context) => fromFindings(epicPlanContract(output, epicSource(context)).verdict.findings);

/**
 * How the requirements were grouped: the number of epics is between `min_epics` and `max_epics`, each
 * `together` list of requirements shares one epic, and each `apart` pair does not.
 */
export const epicsGrouping = (output: string, context: Context) =>
  withValue(epicPlanContract(output, epicSource(context)), (plan) => {
    const { vars } = context;
    const [min, max] = [Number(vars.min_epics ?? 1), Number(vars.max_epics ?? 1)];
    const epicOf = new Map(plan.epics.flatMap((e, i) => e.requirements.map((r) => [r, i] as const)));
    const groups = (json: string | undefined) => JSON.parse(json ?? "[]") as string[][];
    const problems = [
      ...(plan.epics.length < min || plan.epics.length > max ? [`${plan.epics.length} epics, expected ${min === max ? min : `${min} to ${max}`}`] : []),
      ...groups(vars.together).filter((g) => new Set(g.map((r) => epicOf.get(r))).size > 1).map((g) => `${g.join(", ")} are not in one epic`),
      ...groups(vars.apart).filter(([a, b]) => epicOf.get(a!) === epicOf.get(b!)).map(([a, b]) => `${a} and ${b} are in the same epic`),
    ];
    return fromFindings(problems);
  });

export const sizingContract = (output: string) => fromFindings(sizingGate(output).verdict.findings);

export const sizingPath = (output: string, { vars }: Context) =>
  withValue(sizingGate(output), (s) => grade(s.path === vars.expected_path, `got ${s.path}, expected ${vars.expected_path}: ${s.reason}`));

/** As in production: an explanation is checked against the person's text, and against the questions when there are any. */
const explained = (output: string, { vars }: Context) => {
  const questions = (vars.questions ?? "").split("\n").filter((l) => /^\s*\d+\./.test(l)).length;
  return explanationGate(output, { text: vars.text ?? "", ...(questions ? { questions } : {}) });
};

export const explanationContract = (output: string, context: Context) => fromFindings(explained(output, context).verdict.findings);

/**
 * A quote covers the words the case expects: one of `expected_quotes` is inside a quote, or a quote is inside
 * one of them. With `quote_optional`, no quote at all also passes: something is missing rather than wrong.
 * `min_problems` asks for at least that many problems.
 */
export const explanationQuote = (output: string, context: Context) =>
  withValue(explained(output, context), (e) => {
    const { vars } = context;
    const min = Number(vars.min_problems ?? 1);
    if (e.problems.length < min) return grade(false, `${e.problems.length} problem(s), expected at least ${min}`);
    const quotes = e.problems.map((p) => squash(p.quote).toLowerCase()).filter(Boolean);
    const wanted = list(vars.expected_quotes).map((q) => squash(q).toLowerCase());
    if (!quotes.length) return grade(vars.quote_optional === "true", vars.quote_optional === "true" ? "no quote, and none is needed" : `no quote, expected one of: ${wanted.join(" | ")}`);
    const hit = quotes.some((q) => wanted.some((w) => q.includes(w) || (q.length >= 3 && w.includes(q))));
    return grade(hit, hit ? `quoted: ${quotes.join(" | ")}` : `quoted "${quotes.join(" | ")}", expected one of: ${wanted.join(" | ")}`);
  });

export const explanationKind = (output: string, context: Context) =>
  withValue(explained(output, context), (e) => {
    const got = e.problems.map((p) => p.kind as string);
    const wanted = list(context.vars.expected_kinds);
    return grade(got.some((k) => wanted.includes(k)), `got [${got.join(", ")}], expected one of [${wanted.join(", ")}]`);
  });
