import { sourceMarkFindings } from "../context.js";
import type { GateVerdict } from "../gates.js";

export interface Scenario {
  name: string;
  body: string;
}

/** Scenarios in the "## Acceptance Criteria" section, or null when there is no such section. */
export function parseScenarios(story: string): Scenario[] | null {
  const section = story.split(/^## Acceptance Criteria\s*$/m)[1];
  if (section === undefined) return null;
  return section
    .split(/^\s*\**Scenario:/m)
    .slice(1)
    .map((body) => ({ name: (body.split("\n")[0] ?? "").replaceAll("*", "").trim(), body }));
}

export interface StoryOptions {
  role?: string;
  /**
   * The names of the project's sources. When given, every "(from: ...)" mark must name one of them, so an
   * empty list allows no mark. Left out for a story a person wrote, which is taken as written.
   */
  sources?: string[];
}

/**
 * Story contract: title, one story statement, Description then Acceptance Criteria, 2 to 5
 * Given/When/Then scenarios, and no mark naming a source the project does not have.
 * Reports every problem at once, so one retry can fix them all.
 */
export function storyGate(story: string, opts: StoryOptions = {}): GateVerdict {
  const { statement, scenarios, format, marks } = storyFindings(story, opts);
  const findings = [...statement, ...scenarios, ...format, ...marks];
  return { gate: "G2-story", passed: findings.length === 0, findings };
}

/** The same checks, kept apart so evals can score each one. */
export function storyFindings(story: string, opts: StoryOptions = {}) {
  return {
    statement: statementFindings(story, opts.role),
    scenarios: scenarioFindings(story),
    format: formatFindings(story),
    marks: opts.sources ? sourceMarkFindings(story, opts.sources) : [],
  };
}

function statementFindings(story: string, role?: string): string[] {
  const lines = story
    .split("\n")
    .map((l) => l.replaceAll("*", "").trim())
    .filter((l) => /^As an? /i.test(l));
  const line = lines[0];
  if (line === undefined || lines.length !== 1) return [`expected exactly one story statement, found ${lines.length}`];
  const match = /^As an? ([^,]+), I want .+ so that .+\.$/.exec(line);
  if (!match) return [`story statement does not match "As a <role>, I want <task> so that <reason>.": ${line}`];
  if (role && !sameRole(match[1]!, role)) return [`expected the role "${role}": ${line}`];
  return [];
}

/** "Warehouse Leads" and "warehouse lead on shift" both match "warehouse lead"; "user" does not. */
function sameRole(actual: string, expected: string): boolean {
  const words = (s: string) =>
    (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])
      .filter((w) => !["a", "an", "the"].includes(w))
      .map((w) => w.replace(/ies$/, "y").replace(/(?<!s)s$/, ""));
  const have = words(actual);
  return words(expected).every((w) => have.includes(w));
}

function scenarioFindings(story: string): string[] {
  const scenarios = parseScenarios(story);
  if (!scenarios) return ['no "## Acceptance Criteria" section'];
  const findings: string[] = [];
  if (scenarios.length < 2 || scenarios.length > 5) findings.push(`expected 2 to 5 scenarios, found ${scenarios.length}`);
  for (const s of scenarios) {
    if (!/^\s*\**Given\b[\s\S]*^\s*\**When\b[\s\S]*^\s*\**Then\b/m.test(s.body)) {
      findings.push(`scenario "${s.name}" lacks Given, When and Then lines in order`);
    }
  }
  return findings;
}

function formatFindings(story: string): string[] {
  const findings: string[] = [];
  const first = story.split("\n").find((l) => l.trim() !== "") ?? "";
  if (!/^# \S/.test(first)) findings.push('does not start with a "# " title');
  if (/^\s*```/.test(story)) findings.push("wrapped in a code fence");
  const headings = (story.match(/^## .+$/gm) ?? []).map((h) => h.trim());
  if (headings[0] !== "## Description" || headings[1] !== "## Acceptance Criteria") {
    findings.push(`sections are [${headings.join(", ")}], expected Description then Acceptance Criteria first`);
  }
  return findings;
}
